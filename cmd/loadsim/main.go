// Command loadsim simulates a fleet of agents pushing metrics to a
// server-monitor instance for capacity acceptance runs. It is a test tool:
// it fabricates metric values and never reads the local host.
//
// Typical usage:
//
//	loadsim --server http://127.0.0.1:8080 --enroll-token TOKEN \
//	        --agents 100 --interval 15s --duration 10m \
//	        --credential-file ./loadsim-creds.json
//
// The first run enrolls the fleet and saves per-agent credentials; later runs
// reuse the credential file and skip enrollment.
package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	mathrand "math/rand"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/server-monitor/server-monitor/internal/protocol"
)

const (
	requestTimeout   = 10 * time.Second
	maxReconnectWait = 30 * time.Second
	resultBuffer     = 1024
)

type agentCredential struct {
	AgentID    string `json:"agent_id"`
	Credential string `json:"credential"`
}

type failureClass string

const (
	failDial    failureClass = "dial"
	failTimeout failureClass = "timeout"
	failHTTP4xx failureClass = "http_4xx"
	failHTTP5xx failureClass = "http_5xx"
	failWSS     failureClass = "wss"
	failOther   failureClass = "other"
)

type sendResult struct {
	ok        bool
	class     failureClass
	latencyMS float64
}

type aggregator struct {
	mu           sync.Mutex
	okLatencies  []float64 // successful ingests only (the SLO series)
	allLatencies []float64 // every completed round-trip, incl. measured failures
	success      int
	failures     map[failureClass]int
}

func newAggregator() *aggregator {
	return &aggregator{failures: make(map[failureClass]int)}
}

func (a *aggregator) record(r sendResult) {
	a.mu.Lock()
	defer a.mu.Unlock()
	// A measured round-trip (latency > 0) counts toward the all-attempts series
	// even on failure, so timeouts and 5xx are visible in the latency summary
	// instead of silently vanishing.
	if r.latencyMS > 0 {
		a.allLatencies = append(a.allLatencies, r.latencyMS)
	}
	if r.ok {
		a.success++
		a.okLatencies = append(a.okLatencies, r.latencyMS)
		return
	}
	a.failures[r.class]++
}

type runSummary struct {
	total    int
	success  int
	failures map[failureClass]int
	// Percentiles over successful ingests (the SLO).
	p50, p95, p99, max float64
	// Percentiles over all completed round-trips, including failures.
	allP95, allMax float64
}

func (a *aggregator) summary() runSummary {
	a.mu.Lock()
	defer a.mu.Unlock()
	s := runSummary{
		success:  a.success,
		failures: make(map[failureClass]int, len(a.failures)),
	}
	s.total = a.success
	for k, v := range a.failures {
		s.failures[k] = v
		s.total += v
	}
	ps := percentiles(a.okLatencies, 50, 95, 99)
	s.p50, s.p95, s.p99 = ps[0], ps[1], ps[2]
	for _, v := range a.okLatencies {
		if v > s.max {
			s.max = v
		}
	}
	all := percentiles(a.allLatencies, 95)
	s.allP95 = all[0]
	for _, v := range a.allLatencies {
		if v > s.allMax {
			s.allMax = v
		}
	}
	return s
}

// percentiles returns nearest-rank percentile values: for percentile p over n
// sorted samples the result is the value at index ceil(p/100*n) (1-indexed).
// The input slice is not mutated; an empty input yields zeros.
func percentiles(vals []float64, ps ...float64) []float64 {
	out := make([]float64, len(ps))
	if len(vals) == 0 {
		return out
	}
	sorted := append([]float64(nil), vals...)
	sort.Float64s(sorted)
	n := len(sorted)
	for i, p := range ps {
		rank := int(math.Ceil(p / 100 * float64(n)))
		if rank < 1 {
			rank = 1
		}
		if rank > n {
			rank = n
		}
		out[i] = sorted[rank-1]
	}
	return out
}

func saveCredentials(path string, creds []agentCredential) error {
	data, err := json.MarshalIndent(creds, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o600)
}

func loadCredentials(path string) ([]agentCredential, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	var creds []agentCredential
	if err := dec.Decode(&creds); err != nil {
		return nil, fmt.Errorf("credential file: %w", err)
	}
	for i, c := range creds {
		if c.AgentID == "" || c.Credential == "" {
			return nil, fmt.Errorf("credential file entry %d: empty agent_id or credential", i)
		}
	}
	return creds, nil
}

func main() {
	server := flag.String("server", "http://127.0.0.1:8080", "server base URL")
	agents := flag.Int("agents", 100, "number of simulated agents")
	interval := flag.Duration("interval", 15*time.Second, "send interval per agent")
	duration := flag.Duration("duration", 10*time.Minute, "total run duration")
	credFile := flag.String("credential-file", "", "JSON file with agent credentials (created on enroll)")
	enrollToken := flag.String("enroll-token", "", "bootstrap enrollment tokens (comma-separated, consumed one per agent)")
	transport := flag.String("transport", "https", "transport: https or wss")
	probesPerAgent := flag.Int("probes-per-agent", 0, "TCP probe targets to attach per agent (0 = no probes; clamped to protocol max)")
	adminPassword := flag.String("admin-password", "", "admin password (required when --probes-per-agent > 0, to create probe targets via the admin API)")
	flag.Parse()

	if *agents <= 0 || *interval <= 0 || *duration <= 0 {
		fmt.Fprintln(os.Stderr, "loadsim: --agents, --interval and --duration must be positive")
		os.Exit(2)
	}
	if *transport != "https" && *transport != "wss" {
		fmt.Fprintln(os.Stderr, "loadsim: --transport must be https or wss")
		os.Exit(2)
	}
	// Clamp probes to [0, MaxProbeResults]: the batch/agent probe cap is 5, and
	// the admin create-target endpoint rejects the 6th target anyway.
	probes := *probesPerAgent
	if probes < 0 {
		probes = 0
	}
	if probes > protocol.MaxProbeResults {
		probes = protocol.MaxProbeResults
	}
	if probes > 0 && *adminPassword == "" {
		fmt.Fprintln(os.Stderr, "loadsim: --admin-password is required when --probes-per-agent > 0")
		os.Exit(2)
	}
	base := strings.TrimRight(*server, "/")

	creds, err := prepareCredentials(base, *credFile, *enrollToken, *agents)
	if err != nil {
		fmt.Fprintf(os.Stderr, "loadsim: %v\n", err)
		os.Exit(1)
	}
	if len(creds) < *agents {
		fmt.Fprintf(os.Stderr, "loadsim: have %d credentials for %d agents\n", len(creds), *agents)
		os.Exit(1)
	}
	creds = creds[:*agents]

	// Probe targets must be created through the admin API so we get REAL target
	// IDs. The ingest path only persists probe samples whose target_id belongs to
	// the authenticated agent (ProbeTargetBelongsTo guard); fabricated IDs would
	// validate and return 202 but write nothing, silently defeating the DB-load
	// portion of the capacity test. So we provision real targets up front and
	// hand each agent its own target-ID set.
	probeTargets := map[string][]string{}
	if probes > 0 {
		probeTargets, err = provisionProbeTargets(base, *adminPassword, creds, probes)
		if err != nil {
			fmt.Fprintf(os.Stderr, "loadsim: provision probe targets: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("loadsim: provisioned probe targets for %d agents (%d per agent)\n", len(probeTargets), probes)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	ctx, cancel := context.WithTimeout(ctx, *duration)
	defer cancel()

	agg := newAggregator()
	results := make(chan sendResult, resultBuffer)
	var drain sync.WaitGroup
	drain.Add(1)
	go func() {
		defer drain.Done()
		for r := range results {
			agg.record(r)
		}
	}()

	fmt.Printf("loadsim: %d agents, interval %s, duration %s, transport %s\n",
		*agents, *interval, *duration, *transport)
	start := time.Now()

	var wg sync.WaitGroup
	for i, c := range creds {
		wg.Add(1)
		go func(idx int, cred agentCredential) {
			defer wg.Done()
			runAgent(ctx, base, *transport, idx, *agents, *interval, cred, probeTargets[cred.AgentID], results)
		}(i, c)
	}
	wg.Wait()
	close(results)
	drain.Wait()

	elapsed := time.Since(start)
	printSummary(agg.summary(), elapsed)
}

// prepareCredentials loads the credential file when present; otherwise it
// enrolls the requested number of agents using the bootstrap token(s) and
// saves the resulting credentials for reuse.
func prepareCredentials(base, credFile, enrollToken string, agents int) ([]agentCredential, error) {
	if credFile != "" {
		if _, err := os.Stat(credFile); err == nil {
			creds, err := loadCredentials(credFile)
			if err != nil {
				return nil, err
			}
			fmt.Printf("loadsim: loaded %d credentials from %s\n", len(creds), credFile)
			return creds, nil
		}
	}
	if enrollToken == "" {
		return nil, errors.New("no usable --credential-file and no --enroll-token to enroll with")
	}
	tokens := strings.Split(enrollToken, ",")
	// Enrollment tokens are single-use on the server; one distinct token is
	// required per agent being enrolled.
	if len(tokens) < agents {
		return nil, fmt.Errorf("enrolling %d agents requires %d comma-separated single-use tokens, got %d", agents, agents, len(tokens))
	}
	client := &http.Client{Timeout: requestTimeout}
	creds := make([]agentCredential, 0, agents)
	for i := 0; i < agents; i++ {
		cred, err := enrollWithRetry(client, base, tokens[i], i)
		if err != nil {
			return nil, fmt.Errorf("enroll agent %d: %w", i, err)
		}
		creds = append(creds, cred)
	}
	fmt.Printf("loadsim: enrolled %d agents\n", len(creds))
	if credFile != "" {
		if err := saveCredentials(credFile, creds); err != nil {
			return nil, fmt.Errorf("save credentials: %w", err)
		}
		fmt.Printf("loadsim: saved credentials to %s\n", credFile)
	}
	return creds, nil
}

// errEnrollRateLimited marks a 429 from the enrollment endpoint, which is
// rate limited per source IP; loadsim waits for the window and retries.
var errEnrollRateLimited = errors.New("enrollment rate limited")

// enrollWithRetry retries 429 responses for up to three minutes per agent so
// bulk enrollment can proceed at the server's own pace.
func enrollWithRetry(client *http.Client, base, token string, idx int) (agentCredential, error) {
	deadline := time.Now().Add(3 * time.Minute)
	for {
		cred, err := enrollOne(client, base, token, idx)
		if err == nil {
			return cred, nil
		}
		if !errors.Is(err, errEnrollRateLimited) || time.Now().After(deadline) {
			return agentCredential{}, err
		}
		fmt.Printf("loadsim: enrollment rate limited, agent %d waiting 7s\n", idx)
		time.Sleep(7 * time.Second)
	}
}

func enrollOne(client *http.Client, base, token string, idx int) (agentCredential, error) {
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return agentCredential{}, err
	}
	req := protocol.EnrollmentRequest{
		Token:        strings.TrimSpace(token),
		PublicKey:    base64.StdEncoding.EncodeToString(pub),
		Hostname:     fmt.Sprintf("loadsim-%03d", idx),
		OS:           "linux",
		Arch:         "amd64",
		AgentVersion: "loadsim",
	}
	body, err := json.Marshal(req)
	if err != nil {
		return agentCredential{}, err
	}
	resp, err := client.Post(base+"/v1/agent/enroll", "application/json", bytes.NewReader(body))
	if err != nil {
		return agentCredential{}, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		return agentCredential{}, err
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		return agentCredential{}, errEnrollRateLimited
	}
	if resp.StatusCode != http.StatusCreated {
		return agentCredential{}, fmt.Errorf("status %d", resp.StatusCode)
	}
	var er struct {
		AgentID    string `json:"agent_id"`
		Credential string `json:"credential"`
	}
	if err := json.Unmarshal(data, &er); err != nil {
		return agentCredential{}, err
	}
	if er.AgentID == "" || er.Credential == "" {
		return agentCredential{}, errors.New("server returned empty enrollment data")
	}
	return agentCredential{AgentID: er.AgentID, Credential: er.Credential}, nil
}

// adminClient carries the admin session for the CSRF-protected admin API. The
// server sets sm_session + sm_csrf cookies on login; mutating requests must echo
// the sm_csrf cookie value in the X-CSRF-Token header (same shape as the e2e
// global-setup). Cookies are extracted manually from the login response rather
// than via a cookie jar: the server sets Secure cookies (public_url is https)
// while loadsim talks to a plain-http loopback listener, and net/http/cookiejar
// drops Secure cookies on non-https connections. Manual extraction from
// resp.Cookies() ignores the Secure attribute, so it works over http.
type adminClient struct {
	http    *http.Client
	base    string
	csrf    string
	session string
}

// newAdminClient logs in as admin and returns a client holding the session
// cookie value and the csrf token for mutating calls.
func newAdminClient(base, password string) (*adminClient, error) {
	c := &adminClient{http: &http.Client{Timeout: requestTimeout}, base: base}
	body, err := json.Marshal(map[string]string{"password": password})
	if err != nil {
		return nil, err
	}
	resp, err := c.http.Post(base+"/api/v1/auth/login", "application/json", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 16<<10))
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("admin login: status %d", resp.StatusCode)
	}
	for _, ck := range resp.Cookies() {
		switch ck.Name {
		case "sm_csrf":
			c.csrf = ck.Value
		case "sm_session":
			c.session = ck.Value
		}
	}
	if c.csrf == "" || c.session == "" {
		return nil, errors.New("admin login: session/csrf cookies not set")
	}
	return c, nil
}

// authorize attaches the session cookie (and, for mutating verbs, the CSRF
// header) to an admin request.
func (c *adminClient) authorize(req *http.Request, mutating bool) {
	req.AddCookie(&http.Cookie{Name: "sm_session", Value: c.session})
	req.AddCookie(&http.Cookie{Name: "sm_csrf", Value: c.csrf})
	if mutating {
		req.Header.Set("X-CSRF-Token", c.csrf)
	}
}

// listProbeTargets returns the existing probe-target IDs for an agent.
func (c *adminClient) listProbeTargets(agentID string) ([]string, error) {
	req, err := http.NewRequest(http.MethodGet, c.base+"/api/v1/admin/agents/"+url.PathEscape(agentID)+"/probe-targets", nil)
	if err != nil {
		return nil, err
	}
	c.authorize(req, false)
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("list probe targets: status %d", resp.StatusCode)
	}
	var out struct {
		Targets []struct {
			ID string `json:"id"`
		} `json:"targets"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(out.Targets))
	for _, t := range out.Targets {
		ids = append(ids, t.ID)
	}
	return ids, nil
}

// createProbeTarget creates one probe target and returns its real ID.
func (c *adminClient) createProbeTarget(agentID, label, address string) (string, error) {
	body, err := json.Marshal(map[string]string{"label": label, "address": address})
	if err != nil {
		return "", err
	}
	req, err := http.NewRequest(http.MethodPost, c.base+"/api/v1/admin/agents/"+url.PathEscape(agentID)+"/probe-targets", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-CSRF-Token", c.csrf)
	resp, err := c.http.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		return "", err
	}
	if resp.StatusCode != http.StatusCreated {
		return "", fmt.Errorf("create probe target: status %d: %s", resp.StatusCode, strings.TrimSpace(string(data)))
	}
	var out struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return "", err
	}
	if out.ID == "" {
		return "", errors.New("create probe target: empty id")
	}
	return out.ID, nil
}

// provisionProbeTargets makes each agent own `perAgent` real probe targets and
// returns the target IDs keyed by agent ID. It is idempotent across reruns: it
// GETs existing targets first and only creates the shortfall, so a reused
// credential file that already hit the 5-target cap won't error. Real IDs are
// required because the ingest ownership guard silently drops samples for
// target_ids the authenticated agent does not own.
func provisionProbeTargets(base, password string, creds []agentCredential, perAgent int) (map[string][]string, error) {
	admin, err := newAdminClient(base, password)
	if err != nil {
		return nil, err
	}
	out := make(map[string][]string, len(creds))
	for _, cred := range creds {
		existing, err := admin.listProbeTargets(cred.AgentID)
		if err != nil {
			return nil, fmt.Errorf("agent %s: %w", cred.AgentID, err)
		}
		ids := append([]string(nil), existing...)
		// Create only the shortfall up to perAgent. Addresses use TEST-NET-1
		// (RFC5737, 192.0.2.0/24): guaranteed non-routable, and loadsim never
		// dials them anyway — only the server persists the fabricated samples.
		for n := len(ids); n < perAgent; n++ {
			label := fmt.Sprintf("probe-%d", n)
			addr := fmt.Sprintf("192.0.2.%d:443", (n%254)+1)
			tid, err := admin.createProbeTarget(cred.AgentID, label, addr)
			if err != nil {
				return nil, fmt.Errorf("agent %s: %w", cred.AgentID, err)
			}
			ids = append(ids, tid)
		}
		if len(ids) > perAgent {
			ids = ids[:perAgent]
		}
		out[cred.AgentID] = ids
	}
	return out, nil
}

// runAgent drives one simulated agent until ctx is cancelled. Exactly one
// goroutine per agent; the initial phase offset spreads the fleet across the
// interval so sends do not arrive in a burst.
func runAgent(ctx context.Context, base, transport string, idx, fleet int, interval time.Duration, cred agentCredential, probeTargets []string, results chan<- sendResult) {
	phase := time.Duration(int64(interval) * int64(idx) / int64(fleet))
	select {
	case <-ctx.Done():
		return
	case <-time.After(phase):
	}

	gen := newMetricGen(idx, cred.AgentID, interval, probeTargets)
	var sender func(context.Context, *protocol.MetricBatch) sendResult
	switch transport {
	case "wss":
		ws := &wssAgent{base: base, cred: cred}
		defer ws.close()
		sender = ws.send
	default:
		hc := &http.Client{Timeout: requestTimeout}
		authz := "Agent " + cred.AgentID + ":" + cred.Credential
		sender = func(ctx context.Context, b *protocol.MetricBatch) sendResult {
			return httpSend(ctx, hc, base, authz, b)
		}
	}

	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		batch := gen.next(time.Now().UTC())
		res := sender(ctx, batch)
		select {
		case results <- res:
		case <-ctx.Done():
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func httpSend(ctx context.Context, client *http.Client, base, authz string, batch *protocol.MetricBatch) sendResult {
	body, err := json.Marshal(batch)
	if err != nil {
		return sendResult{class: failOther}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/v1/agent/metrics", bytes.NewReader(body))
	if err != nil {
		return sendResult{class: failOther}
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", authz)
	start := time.Now()
	resp, err := client.Do(req)
	lat := float64(time.Since(start).Microseconds()) / 1000
	if err != nil {
		return sendResult{class: classifyNetErr(err), latencyMS: lat}
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 16<<10))
	switch {
	case resp.StatusCode == http.StatusAccepted:
		return sendResult{ok: true, latencyMS: lat}
	case resp.StatusCode >= 400 && resp.StatusCode < 500:
		return sendResult{class: failHTTP4xx, latencyMS: lat}
	case resp.StatusCode >= 500:
		return sendResult{class: failHTTP5xx, latencyMS: lat}
	default:
		return sendResult{class: failOther, latencyMS: lat}
	}
}

func classifyNetErr(err error) failureClass {
	if errors.Is(err, context.DeadlineExceeded) {
		return failTimeout
	}
	var ne interface{ Timeout() bool }
	if errors.As(err, &ne) && ne.Timeout() {
		return failTimeout
	}
	return failDial
}

// wssAgent maintains one stream connection with a persistent reader goroutine,
// reconnecting with bounded backoff. The continuous read is required: the
// websocket library only processes control frames (the server's 30 s pings)
// while a Read is in flight, so a write-then-read client would miss pongs and
// be dropped by the server between sends.
type wssAgent struct {
	base    string
	cred    agentCredential
	backoff time.Duration

	conn     *websocket.Conn
	acks     chan map[string]any
	readDone chan struct{}
}

func (w *wssAgent) close() {
	if w.conn != nil {
		_ = w.conn.CloseNow()
		<-w.readDone // reader exits once the connection is torn down
		w.conn = nil
		w.acks = nil
		w.readDone = nil
	}
}

func (w *wssAgent) bumpBackoff() {
	w.backoff = min(max(w.backoff*2, time.Second), maxReconnectWait)
}

func (w *wssAgent) connect(ctx context.Context) error {
	if w.conn != nil {
		return nil
	}
	if w.backoff > 0 {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(w.backoff):
		}
	}
	dialCtx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	conn, _, err := websocket.Dial(dialCtx, w.base+"/v1/agent/stream", &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": {"Agent " + w.cred.AgentID + ":" + w.cred.Credential}},
	})
	if err != nil {
		w.bumpBackoff()
		return err
	}
	acks := make(chan map[string]any, 1)
	done := make(chan struct{})
	// Persistent reader: replies to server pings implicitly and demuxes acks.
	// config_hint frames are informational and skipped.
	go func() {
		defer close(done)
		for {
			var msg map[string]any
			if err := wsjson.Read(ctx, conn, &msg); err != nil {
				return
			}
			if t, _ := msg["type"].(string); t == "config_hint" {
				continue
			}
			select {
			case acks <- msg:
			default:
				// Drop a stale undelivered ack, keep the latest.
				select {
				case <-acks:
				default:
				}
				select {
				case acks <- msg:
				default:
				}
			}
		}
	}()
	w.conn = conn
	w.acks = acks
	w.readDone = done
	w.backoff = 0
	return nil
}

func (w *wssAgent) send(ctx context.Context, batch *protocol.MetricBatch) sendResult {
	if err := w.connect(ctx); err != nil {
		return sendResult{class: failWSS}
	}
	start := time.Now()
	writeCtx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	if err := wsjson.Write(writeCtx, w.conn, batch); err != nil {
		w.close()
		w.bumpBackoff()
		return sendResult{class: failWSS}
	}
	select {
	case <-ctx.Done():
		return sendResult{class: failWSS}
	case <-w.readDone:
		w.close()
		w.bumpBackoff()
		return sendResult{class: failWSS}
	case <-time.After(requestTimeout):
		w.close()
		w.bumpBackoff()
		return sendResult{class: failTimeout, latencyMS: float64(time.Since(start).Microseconds()) / 1000}
	case ack := <-w.acks:
		lat := float64(time.Since(start).Microseconds()) / 1000
		if ack["status"] == "accepted" {
			return sendResult{ok: true, latencyMS: lat}
		}
		return sendResult{class: failOther, latencyMS: lat}
	}
}

// metricGen fabricates plausible metric batches with wandering utilization and
// monotonically growing counters. Values are seeded per agent for determinism.
type metricGen struct {
	agentID string
	rng     *mathrand.Rand
	seq     uint64
	cpu     float64
	mem     float64
	rx1     uint64
	tx1     uint64
	rx2     uint64
	tx2     uint64
	uptime  uint64
	// uptimeStep is the interval's whole seconds, added to uptime each tick so
	// uptime tracks wall time regardless of the configured --interval (it used
	// to be hardcoded to 15).
	uptimeStep uint64
	// probeTargets are the REAL target IDs provisioned for this agent through the
	// admin API. Only these are persisted by the ingest ownership guard, so
	// probes are attached solely when the fleet was provisioned with targets.
	probeTargets []string
	// probeRTT wanders per target to make the fabricated latency series plausible.
	probeRTT []float64
}

func newMetricGen(idx int, agentID string, interval time.Duration, probeTargets []string) *metricGen {
	rng := mathrand.New(mathrand.NewSource(int64(idx) + 1))
	g := &metricGen{
		agentID:      agentID,
		rng:          rng,
		cpu:          5 + rng.Float64()*60,
		mem:          30 + rng.Float64()*40,
		uptime:       uint64(3600 + idx),
		uptimeStep:   uint64(interval / time.Second),
		probeTargets: probeTargets,
	}
	if g.uptimeStep == 0 {
		// Sub-second intervals still advance uptime by at least one second so the
		// counter stays monotonic and non-flat.
		g.uptimeStep = 1
	}
	// Seed each target's RTT somewhere in the 5-80 ms band it will wander within.
	g.probeRTT = make([]float64, len(probeTargets))
	for i := range g.probeRTT {
		g.probeRTT[i] = 5 + rng.Float64()*75
	}
	return g
}

func (g *metricGen) next(now time.Time) *protocol.MetricBatch {
	g.seq++
	g.uptime += g.uptimeStep
	g.cpu = wander(g.rng, g.cpu, 5, 95, 8)
	g.mem = wander(g.rng, g.mem, 30, 95, 3)
	g.rx1 += uint64(g.rng.Intn(2_000_000))
	g.tx1 += uint64(g.rng.Intn(1_000_000))
	g.rx2 += uint64(g.rng.Intn(200_000))
	g.tx2 += uint64(g.rng.Intn(100_000))

	const memTotal = uint64(8 << 30)
	used := uint64(float64(memTotal) * g.mem / 100)
	b := &protocol.MetricBatch{
		ProtocolVersion: 1,
		AgentID:         g.agentID,
		Timestamp:       now,
		Sequence:        g.seq,
		CPU:             protocol.CPUMetrics{UsagePercent: round2(g.cpu), CoreCount: 4},
		Memory: protocol.MemoryMetrics{
			TotalBytes:     memTotal,
			UsedBytes:      used,
			AvailableBytes: memTotal - used,
			UsagePercent:   round2(g.mem),
		},
		Load:          protocol.LoadMetrics{Load1: round2(g.cpu / 25), Load5: round2(g.cpu / 30), Load15: round2(g.cpu / 40)},
		UptimeSeconds: g.uptime,
		ProcessCount:  uint64(80 + g.rng.Intn(40)),
		Disks: []protocol.Disk{
			{Mount: "/", Device: "sda1", FSType: "ext4", TotalBytes: 100 << 30, UsedBytes: 40 << 30, FreeBytes: 60 << 30, UsagePercent: 40},
			{Mount: "/data", Device: "sdb1", FSType: "ext4", TotalBytes: 500 << 30, UsedBytes: 200 << 30, FreeBytes: 300 << 30, UsagePercent: 40},
		},
		NICs: []protocol.NIC{
			{Name: "eth0", RXBytesTotal: g.rx1, TXBytesTotal: g.tx1, RXBytesPerSecond: float64(g.rx1 % 100_000), TXBytesPerSecond: float64(g.tx1 % 50_000)},
			{Name: "eth1", RXBytesTotal: g.rx2, TXBytesTotal: g.tx2, RXBytesPerSecond: float64(g.rx2 % 10_000), TXBytesPerSecond: float64(g.tx2 % 5_000)},
		},
	}
	// One ProbeResult per provisioned target. RTT wanders within 5-80 ms; ~3% of
	// ticks report a nil RTT to exercise the failed-probe path. len is already
	// bounded to MaxProbeResults by the clamp at provisioning time.
	if n := len(g.probeTargets); n > 0 {
		b.Probes = make([]protocol.ProbeResult, n)
		for i, tid := range g.probeTargets {
			pr := protocol.ProbeResult{TargetID: tid}
			if g.rng.Float64() >= 0.03 {
				g.probeRTT[i] = wander(g.rng, g.probeRTT[i], 5, 80, 6)
				rtt := round2(g.probeRTT[i])
				pr.RTTMillis = &rtt
			}
			b.Probes[i] = pr
		}
	}
	return b
}

func wander(rng *mathrand.Rand, v, lo, hi, step float64) float64 {
	v += (rng.Float64() - 0.5) * 2 * step
	if v < lo {
		v = lo
	}
	if v > hi {
		v = hi
	}
	return v
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }

func printSummary(s runSummary, elapsed time.Duration) {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	fmt.Println("--- loadsim summary ---")
	fmt.Printf("elapsed:      %s\n", elapsed.Round(time.Millisecond))
	fmt.Printf("total sends:  %d\n", s.total)
	fmt.Printf("success:      %d\n", s.success)
	if len(s.failures) == 0 {
		fmt.Printf("failures:     0\n")
	} else {
		fmt.Printf("failures:\n")
		for class, n := range s.failures {
			fmt.Printf("  %-9s   %d\n", class, n)
		}
	}
	fmt.Printf("ok latency p50:  %.1f ms\n", s.p50)
	fmt.Printf("ok latency p95:  %.1f ms\n", s.p95)
	fmt.Printf("ok latency p99:  %.1f ms\n", s.p99)
	fmt.Printf("ok latency max:  %.1f ms\n", s.max)
	// All-attempts series makes degradation visible: timeouts and 5xx keep
	// their measured round-trip time here instead of vanishing from the SLO row.
	fmt.Printf("all latency p95: %.1f ms\n", s.allP95)
	fmt.Printf("all latency max: %.1f ms\n", s.allMax)
	if elapsed > 0 {
		fmt.Printf("attempts/s:      %.1f\n", float64(s.total)/elapsed.Seconds())
		fmt.Printf("accepted/s:      %.1f\n", float64(s.success)/elapsed.Seconds())
	}
	fmt.Printf("mem sys:         %.1f MiB\n", float64(ms.Sys)/(1<<20))
	fmt.Printf("mem heap:        %.1f MiB\n", float64(ms.HeapAlloc)/(1<<20))
}
