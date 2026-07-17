package config

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func validMasterKey() string {
	raw := make([]byte, 32)
	for i := range raw {
		raw[i] = byte(i + 1)
	}
	return base64.StdEncoding.EncodeToString(raw)
}

func TestAgentServerURLCanonicalized(t *testing.T) {
	cfg, err := LoadAgent("", map[string]string{"SM_SERVER_URL": "HTTPS://Monitor.Example.COM:443/base/"}, AgentOverrides{})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.ServerURL != "https://monitor.example.com/base" {
		t.Fatalf("server_url=%q", cfg.ServerURL)
	}
}

func TestAgentServerURLRejectsUserinfoQueryFragment(t *testing.T) {
	for _, raw := range []string{
		"https://user:pass@example.com",
		"https://example.com/?x=1",
		"https://example.com/#frag",
	} {
		if _, err := LoadAgent("", map[string]string{"SM_SERVER_URL": raw}, AgentOverrides{}); err == nil {
			t.Errorf("LoadAgent(%q) succeeded", raw)
		}
	}
}
func TestServerDefaults(t *testing.T) {
	cfg, err := LoadServer("", map[string]string{}, ServerOverrides{})
	if err != nil {
		t.Fatalf("LoadServer: %v", err)
	}
	if cfg.ListenAddr != DefaultListenAddr {
		t.Errorf("ListenAddr = %q, want %q", cfg.ListenAddr, DefaultListenAddr)
	}
	if cfg.DBPath != DefaultDBPath {
		t.Errorf("DBPath = %q, want %q", cfg.DBPath, DefaultDBPath)
	}
	if cfg.MasterKey != "" || cfg.PublicURL != "" {
		t.Errorf("optional fields should be empty by default: %+v", cfg)
	}
}

func TestAgentDefaults(t *testing.T) {
	cfg, err := LoadAgent("", map[string]string{}, AgentOverrides{})
	if err != nil {
		t.Fatalf("LoadAgent: %v", err)
	}
	if cfg.SampleInterval != DefaultSampleInterval {
		t.Errorf("SampleInterval = %v, want %v", cfg.SampleInterval, DefaultSampleInterval)
	}
	if cfg.StateDir != "/var/lib/server-monitor" {
		t.Errorf("StateDir = %q", cfg.StateDir)
	}
}

func TestServerYAMLThenEnvThenCLI(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "server.yaml")
	keyYAML := validMasterKey()
	content := "listen_addr: 10.0.0.1:9000\n" +
		"db_path: /tmp/from-yaml.db\n" +
		"master_key: " + keyYAML + "\n" +
		"public_url: https://yaml.example.com\n"
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}

	envKey := validMasterKey()
	// flip last byte to make distinct
	envRaw, _ := base64.StdEncoding.DecodeString(envKey)
	envRaw[0] ^= 0xff
	envKey = base64.StdEncoding.EncodeToString(envRaw)

	env := map[string]string{
		"SM_LISTEN_ADDR": "10.0.0.2:9001",
		"SM_DB_PATH":     "/tmp/from-env.db",
		"SM_MASTER_KEY":  envKey,
		"SM_PUBLIC_URL":  "https://env.example.com",
	}
	cfg, err := LoadServer(path, env, ServerOverrides{})
	if err != nil {
		t.Fatalf("env over yaml: %v", err)
	}
	if cfg.ListenAddr != "10.0.0.2:9001" || cfg.DBPath != "/tmp/from-env.db" ||
		cfg.MasterKey != envKey || cfg.PublicURL != "https://env.example.com" {
		t.Fatalf("env precedence failed: %+v", cfg)
	}

	cliKeyRaw := make([]byte, 32)
	for i := range cliKeyRaw {
		cliKeyRaw[i] = 0xaa
	}
	cliKey := base64.StdEncoding.EncodeToString(cliKeyRaw)
	listen := "10.0.0.3:9002"
	db := "/tmp/from-cli.db"
	pub := "https://cli.example.com"
	cfg, err = LoadServer(path, env, ServerOverrides{
		ListenAddr: &listen,
		DBPath:     &db,
		MasterKey:  &cliKey,
		PublicURL:  &pub,
	})
	if err != nil {
		t.Fatalf("cli over env: %v", err)
	}
	if cfg.ListenAddr != listen || cfg.DBPath != db || cfg.MasterKey != cliKey || cfg.PublicURL != pub {
		t.Fatalf("cli precedence failed: %+v", cfg)
	}
}

func TestAgentPrecedence(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "agent.yaml")
	content := "server_url: https://yaml.example.com\nsample_interval: 20s\nstate_dir: /yaml/state\n"
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	env := map[string]string{
		"SM_SERVER_URL":      "https://env.example.com",
		"SM_SAMPLE_INTERVAL": "30s",
		"SM_STATE_DIR":       "/env/state",
	}
	cfg, err := LoadAgent(path, env, AgentOverrides{})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.ServerURL != "https://env.example.com" || cfg.SampleInterval != 30*time.Second || cfg.StateDir != "/env/state" {
		t.Fatalf("env precedence: %+v", cfg)
	}

	url := "https://cli.example.com"
	iv := 45 * time.Second
	st := "/cli/state"
	cfg, err = LoadAgent(path, env, AgentOverrides{ServerURL: &url, SampleInterval: &iv, StateDir: &st})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.ServerURL != url || cfg.SampleInterval != iv || cfg.StateDir != st {
		t.Fatalf("cli precedence: %+v", cfg)
	}
}

func TestSampleIntervalValidation(t *testing.T) {
	cases := []struct {
		name    string
		iv      time.Duration
		wantErr bool
	}{
		{"ok-10s", 10 * time.Second, false},
		{"ok-60s", 60 * time.Second, false},
		{"ok-15s", 15 * time.Second, false},
		{"too-short", 9 * time.Second, true},
		{"too-long", 61 * time.Second, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cfg := AgentConfig{SampleInterval: tc.iv, StateDir: "/var/lib/server-monitor"}
			err := cfg.Validate()
			if tc.wantErr && err == nil {
				t.Fatal("expected error")
			}
			if !tc.wantErr && err != nil {
				t.Fatalf("unexpected: %v", err)
			}
		})
	}
}

func TestAgentServerURLMustBeHTTPS(t *testing.T) {
	cfg := AgentConfig{
		ServerURL:      "http://insecure.example.com",
		SampleInterval: 15 * time.Second,
		StateDir:       "/var/lib/server-monitor",
	}
	if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "https") {
		t.Fatalf("want https error, got %v", err)
	}
	cfg.ServerURL = "https://secure.example.com"
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestServerMasterKeyValidation(t *testing.T) {
	cfg := ServerConfig{ListenAddr: DefaultListenAddr, DBPath: DefaultDBPath, MasterKey: "not-base64!!!"}
	if err := cfg.Validate(); err == nil {
		t.Fatal("expected base64 error")
	}
	short := base64.StdEncoding.EncodeToString([]byte("too-short"))
	cfg.MasterKey = short
	if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "32") {
		t.Fatalf("want 32-byte error, got %v", err)
	}
	cfg.MasterKey = validMasterKey()
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestServerPublicURLMustBeHTTPS(t *testing.T) {
	cfg := ServerConfig{ListenAddr: DefaultListenAddr, DBPath: DefaultDBPath, PublicURL: "http://x.example.com"}
	if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "https") {
		t.Fatalf("want https error, got %v", err)
	}
	cfg.PublicURL = "https://x.example.com"
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestServerStringNeverIncludesMasterKey(t *testing.T) {
	key := validMasterKey()
	cfg := ServerConfig{
		ListenAddr: DefaultListenAddr,
		DBPath:     DefaultDBPath,
		MasterKey:  key,
		PublicURL:  "https://x.example.com",
	}
	s := cfg.String()
	if strings.Contains(s, key) {
		t.Fatalf("String leaked master key: %s", s)
	}
	if !strings.Contains(s, "master_key_set=true") {
		t.Fatalf("expected redacted flag, got %s", s)
	}
}

func TestParseFlatYAML(t *testing.T) {
	src := `
# comment
listen_addr: "127.0.0.1:8080"
db_path: /var/lib/server-monitor/server.db
public_url: 'https://example.com'
`
	m, err := ParseFlatYAML(src)
	if err != nil {
		t.Fatal(err)
	}
	if m["listen_addr"] != "127.0.0.1:8080" || m["db_path"] != "/var/lib/server-monitor/server.db" || m["public_url"] != "https://example.com" {
		t.Fatalf("parsed: %#v", m)
	}
}

func TestParseFlatYAMLRejectsNested(t *testing.T) {
	_, err := ParseFlatYAML("parent:\n  child: 1\n")
	if err == nil {
		t.Fatal("expected nested rejection")
	}
}

func TestLoadServerRejectsUnknownYAMLKey(t *testing.T) {
	path := filepath.Join(t.TempDir(), "server.yaml")
	if err := os.WriteFile(path, []byte("listen_addr: 127.0.0.1:8080\nunknown_setting: enabled\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := LoadServer(path, map[string]string{}, ServerOverrides{})
	if err == nil || !strings.Contains(err.Error(), "unknown configuration key") {
		t.Fatalf("expected unknown-key error, got %v", err)
	}
}

func TestLoadAgentRejectsUnknownYAMLKey(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agent.yaml")
	if err := os.WriteFile(path, []byte("server_url: https://monitor.example.com\nextra: enabled\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := LoadAgent(path, map[string]string{}, AgentOverrides{})
	if err == nil || !strings.Contains(err.Error(), "unknown configuration key") {
		t.Fatalf("expected unknown-key error, got %v", err)
	}
}

func TestParseFlatYAMLRejectsUnsupportedSyntax(t *testing.T) {
	cases := []string{
		"listen_addr: !custom 127.0.0.1:8080\n",
		"listen_addr: &address 127.0.0.1:8080\n",
		"listen_addr: *address\n",
		"db_path: /var/lib/server-monitor/server.db &database\n",
		"listen_addr: 127.0.0.1:8080 !tag\n",
		"public_url: https://monitor.example.com *shared\n",
		"listen_addr: |\nvalue\n",
		"listen_addr: >\nvalue\n",
		"listen_addr: {host: 127.0.0.1}\n",
		"listen_addr: [127.0.0.1:8080]\n",
		"listen_addr:\n",
		"listen_addr: 127.0.0.1:8080\n---\n",
		"- listen_addr: 127.0.0.1:8080\n",
		"listen_addr: 127.0.0.1:8080\nlisten_addr: 127.0.0.1:8081\n",
	}
	for _, src := range cases {
		t.Run(strings.ReplaceAll(src, "\n", "_"), func(t *testing.T) {
			if _, err := ParseFlatYAML(src); err == nil {
				t.Fatalf("expected syntax rejection for %q", src)
			}
		})
	}
}

func TestParseFlatYAMLAllowsOrdinaryURLAndPathPunctuation(t *testing.T) {
	src := "public_url: https://monitor.example.com/path?value=!ordinary&other=*literal\n" +
		"db_path: /var/lib/server-monitor/a&b.db\n"
	m, err := ParseFlatYAML(src)
	if err != nil {
		t.Fatalf("ordinary punctuation should be accepted: %v", err)
	}
	if m["public_url"] != "https://monitor.example.com/path?value=!ordinary&other=*literal" || m["db_path"] != "/var/lib/server-monitor/a&b.db" {
		t.Fatalf("parsed values: %#v", m)
	}
}

func TestParseDurationSeconds(t *testing.T) {
	d, err := parseDurationSeconds("15")
	if err != nil || d != 15*time.Second {
		t.Fatalf("got %v %v", d, err)
	}
	d, err = parseDurationSeconds("20s")
	if err != nil || d != 20*time.Second {
		t.Fatalf("got %v %v", d, err)
	}
}

func TestLoadServerMissingYAML(t *testing.T) {
	_, err := LoadServer(filepath.Join(t.TempDir(), "missing.yaml"), map[string]string{}, ServerOverrides{})
	if err == nil {
		t.Fatal("expected error for missing file")
	}
}

func TestAgentSampleIntervalBareIntegerFromYAML(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "agent.yaml")
	if err := os.WriteFile(path, []byte("sample_interval: 12\nserver_url: https://a.example.com\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := LoadAgent(path, map[string]string{}, AgentOverrides{})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.SampleInterval != 12*time.Second {
		t.Fatalf("interval = %v", cfg.SampleInterval)
	}
}

func TestAgentTrafficDefaultsAndPrecedence(t *testing.T) {
	cfg, err := LoadAgent("", map[string]string{}, AgentOverrides{})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.TrafficResetDay != 1 || cfg.TrafficTimezone != "UTC" || cfg.TrafficExcludeNames != "" {
		t.Fatalf("defaults: %+v", cfg)
	}

	dir := t.TempDir()
	path := filepath.Join(dir, "agent.yaml")
	content := "server_url: https://yaml.example.com\n" +
		"sample_interval: 20s\n" +
		"state_dir: /yaml/state\n" +
		"traffic_reset_day: 10\n" +
		"traffic_timezone: Asia/Shanghai\n" +
		"traffic_exclude_names: docker0\n"
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	env := map[string]string{
		"SM_TRAFFIC_RESET_DAY":     "15",
		"SM_TRAFFIC_TIMEZONE":      "America/New_York",
		"SM_TRAFFIC_EXCLUDE_NAMES": "veth0,br0",
	}
	cfg, err = LoadAgent(path, env, AgentOverrides{})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.TrafficResetDay != 15 || cfg.TrafficTimezone != "America/New_York" || cfg.TrafficExcludeNames != "veth0,br0" {
		t.Fatalf("env precedence: %+v", cfg)
	}

	day := 20
	zone := "Europe/Berlin"
	excl := "tun0"
	cfg, err = LoadAgent(path, env, AgentOverrides{
		TrafficResetDay:     &day,
		TrafficTimezone:     &zone,
		TrafficExcludeNames: &excl,
	})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.TrafficResetDay != 20 || cfg.TrafficTimezone != zone || cfg.TrafficExcludeNames != excl {
		t.Fatalf("cli precedence: %+v", cfg)
	}
}

func TestTrafficResetDayInvalidIntegerErrors(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "agent.yaml")
	if err := os.WriteFile(path, []byte("traffic_reset_day: not-a-number\nsample_interval: 15s\nstate_dir: /tmp/state\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := LoadAgent(path, map[string]string{}, AgentOverrides{})
	if err == nil || !strings.Contains(err.Error(), "traffic_reset_day") {
		t.Fatalf("want traffic_reset_day error, got %v", err)
	}

	_, err = LoadAgent("", map[string]string{"SM_TRAFFIC_RESET_DAY": "abc"}, AgentOverrides{})
	if err == nil || !strings.Contains(err.Error(), "traffic_reset_day") {
		t.Fatalf("want env parse error, got %v", err)
	}

	_, err = LoadAgent("", map[string]string{"SM_TRAFFIC_RESET_DAY": "29"}, AgentOverrides{})
	if err == nil || !strings.Contains(err.Error(), "traffic_reset_day") {
		t.Fatalf("want range error, got %v", err)
	}

	_, err = LoadAgent("", map[string]string{"SM_TRAFFIC_TIMEZONE": "Not/AZone"}, AgentOverrides{})
	if err == nil || !strings.Contains(err.Error(), "traffic_timezone") {
		t.Fatalf("want timezone error, got %v", err)
	}
}
