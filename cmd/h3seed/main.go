// Command h3seed is a throwaway capacity-test seeder for the H3 loadsim run.
// It bypasses the enroll (10/min) and token (20/min) HTTP rate limits by
// enrolling agents and creating probe targets directly against a stopped DB,
// then writing a loadsim-format credential file. Delete after use.
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"time"

	"github.com/server-monitor/server-monitor/internal/protocol"
	"github.com/server-monitor/server-monitor/internal/server/enroll"
	"github.com/server-monitor/server-monitor/internal/server/store"
)

func main() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, "usage: h3seed <db_path> <out_cred_file> [agents] [probes_per_agent]")
		os.Exit(2)
	}
	dbPath := os.Args[1]
	outFile := os.Args[2]
	agents := 100
	perAgent := 3
	if len(os.Args) > 3 {
		fmt.Sscanf(os.Args[3], "%d", &agents)
	}
	if len(os.Args) > 4 {
		fmt.Sscanf(os.Args[4], "%d", &perAgent)
	}

	s, err := store.Open(dbPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "open store: %v\n", err)
		os.Exit(1)
	}
	defer s.Close()
	if err := s.Migrate(); err != nil {
		fmt.Fprintf(os.Stderr, "migrate: %v\n", err)
		os.Exit(1)
	}

	svc := &enroll.Service{Store: s}
	ctx := context.Background()

	type cred struct {
		AgentID    string `json:"agent_id"`
		Credential string `json:"credential"`
	}
	creds := make([]cred, 0, agents)

	for i := 0; i < agents; i++ {
		raw, _, err := svc.CreateBootstrapToken(ctx, fmt.Sprintf("h3-%03d", i), time.Hour)
		if err != nil {
			fmt.Fprintf(os.Stderr, "token %d: %v\n", i, err)
			os.Exit(1)
		}
		pub, _, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			fmt.Fprintf(os.Stderr, "keygen %d: %v\n", i, err)
			os.Exit(1)
		}
		res, err := svc.Enroll(ctx, &protocol.EnrollmentRequest{
			Token:        raw,
			PublicKey:    base64.StdEncoding.EncodeToString(pub),
			Hostname:     fmt.Sprintf("h3-%03d", i),
			OS:           "linux",
			Arch:         "amd64",
			AgentVersion: "h3",
		})
		if err != nil {
			fmt.Fprintf(os.Stderr, "enroll %d: %v\n", i, err)
			os.Exit(1)
		}
		for j := 0; j < perAgent; j++ {
			// Distinct loopback-ish host:port per target; loadsim fabricates RTT,
			// the agent never actually dials these in the sim.
			addr := fmt.Sprintf("10.%d.%d.%d:443", (i>>8)&0xff, i&0xff, j+1)
			if _, err := s.CreateProbeTarget(ctx, res.AgentID, fmt.Sprintf("probe-%d", j), addr); err != nil {
				fmt.Fprintf(os.Stderr, "probe %d/%d: %v\n", i, j, err)
				os.Exit(1)
			}
		}
		creds = append(creds, cred{AgentID: res.AgentID, Credential: res.Credential})
	}

	data, err := json.MarshalIndent(creds, "", "  ")
	if err != nil {
		fmt.Fprintf(os.Stderr, "marshal: %v\n", err)
		os.Exit(1)
	}
	if err := os.WriteFile(outFile, data, 0o600); err != nil {
		fmt.Fprintf(os.Stderr, "write: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("seeded %d agents, %d probe targets each -> %s\n", len(creds), perAgent, outFile)
}
