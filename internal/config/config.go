// Package config loads server and agent settings from YAML, environment, and CLI.
//
// Configuration precedence (highest wins): CLI flags > SM_* environment variables > YAML file > built-in defaults.
//
// Supported YAML format is deliberately limited to a flat map of scalar key: value pairs.
// Nested maps, lists, multi-document streams, anchors, tags, and flow collections are not supported.
// Lines may be blank or start with '#' for comments. Keys and values may be quoted with single or double quotes.
// Example:
//
//	# server.yaml
//	listen_addr: "127.0.0.1:8080"
//	db_path: /var/lib/server-monitor/server.db
//	master_key: "base64-encoded-32-byte-key"
//	public_url: "https://monitor.example.com"
package config

import (
	"encoding/base64"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/server-monitor/server-monitor/internal/baseurl"
)

// Server defaults for production Linux hosts.
const (
	// DefaultListenAddr is the loopback HTTP bind address (TLS at reverse proxy).
	DefaultListenAddr = "127.0.0.1:8080"
	// DefaultDBPath is the default SQLite database path.
	DefaultDBPath = "/var/lib/server-monitor/server.db"
	// DefaultSampleInterval is the agent sampling period.
	DefaultSampleInterval = 10 * time.Second
	// MinSampleInterval is the lower bound for agent sampling.
	MinSampleInterval = 10 * time.Second
	// MaxSampleInterval is the upper bound for agent sampling.
	MaxSampleInterval = 60 * time.Second
)

// ServerConfig holds control-plane runtime settings.
type ServerConfig struct {
	// ListenAddr is the HTTP bind address (host:port).
	ListenAddr string
	// DBPath is the SQLite database file path.
	DBPath string
	// MasterKey is an optional 32-byte key encoded as standard base64 (never log this value).
	MasterKey string
	// PublicURL is the external HTTPS base URL advertised to agents.
	PublicURL string
}

// AgentConfig holds agent runtime settings.
type AgentConfig struct {
	// ServerURL is the control-plane HTTPS base URL.
	ServerURL string
	// SampleInterval is how often metrics are collected.
	SampleInterval time.Duration
	// StateDir stores agent state (credentials, spool).
	StateDir string
	// TrafficResetDay is the local calendar day (1–28) for traffic cycle reset. Default 1.
	TrafficResetDay int
	// TrafficTimezone is the IANA timezone used for traffic cycle boundaries. Default UTC.
	TrafficTimezone string
	// TrafficExcludeNames is a CSV of NIC names excluded from traffic totals (in addition to lo).
	TrafficExcludeNames string
}

var (
	allowedServerKeys = map[string]struct{}{
		"listen_addr": {},
		"db_path":     {},
		"master_key":  {},
		"public_url":  {},
	}
	allowedAgentKeys = map[string]struct{}{
		"server_url":            {},
		"sample_interval":       {},
		"state_dir":             {},
		"traffic_reset_day":     {},
		"traffic_timezone":      {},
		"traffic_exclude_names": {},
	}
)

// ServerOverrides carries optional higher-precedence values (CLI flags).
// A nil pointer means "not set at this layer".
type ServerOverrides struct {
	ListenAddr *string
	DBPath     *string
	MasterKey  *string
	PublicURL  *string
}

// AgentOverrides carries optional higher-precedence values (CLI flags).
type AgentOverrides struct {
	ServerURL           *string
	SampleInterval      *time.Duration
	StateDir            *string
	TrafficResetDay     *int
	TrafficTimezone     *string
	TrafficExcludeNames *string
}

// LoadServer builds a ServerConfig using the documented precedence chain.
// yamlPath may be empty to skip file loading.
func LoadServer(yamlPath string, env map[string]string, cli ServerOverrides) (ServerConfig, error) {
	cfg := ServerConfig{
		ListenAddr: DefaultListenAddr,
		DBPath:     DefaultDBPath,
	}

	if yamlPath != "" {
		fileVals, err := parseFlatYAMLFile(yamlPath, allowedServerKeys)
		if err != nil {
			return ServerConfig{}, fmt.Errorf("load server config: %w", err)
		}
		applyServerMap(&cfg, fileVals)
	}

	if env == nil {
		env = environMap()
	}
	applyServerEnv(&cfg, env)
	applyServerCLI(&cfg, cli)

	if err := cfg.Validate(); err != nil {
		return ServerConfig{}, err
	}
	if cfg.PublicURL != "" {
		cfg.PublicURL, _ = baseurl.Canonicalize(cfg.PublicURL)
	}
	return cfg, nil
}

// LoadAgent builds an AgentConfig using the documented precedence chain.
// yamlPath may be empty to skip file loading.
func LoadAgent(yamlPath string, env map[string]string, cli AgentOverrides) (AgentConfig, error) {
	cfg := AgentConfig{
		SampleInterval:  DefaultSampleInterval,
		StateDir:        "/var/lib/server-monitor",
		TrafficResetDay: 1,
		TrafficTimezone: "UTC",
	}

	if yamlPath != "" {
		fileVals, err := parseFlatYAMLFile(yamlPath, allowedAgentKeys)
		if err != nil {
			return AgentConfig{}, fmt.Errorf("load agent config: %w", err)
		}
		applyAgentMap(&cfg, fileVals)
	}

	if env == nil {
		env = environMap()
	}
	applyAgentEnv(&cfg, env)
	applyAgentCLI(&cfg, cli)

	if err := cfg.Validate(); err != nil {
		return AgentConfig{}, err
	}
	if cfg.ServerURL != "" {
		cfg.ServerURL, _ = baseurl.Canonicalize(cfg.ServerURL)
	}
	return cfg, nil
}

// Validate checks server settings for production safety constraints.
func (c ServerConfig) Validate() error {
	if c.ListenAddr == "" {
		return fmt.Errorf("listen_addr is required")
	}
	if c.DBPath == "" {
		return fmt.Errorf("db_path is required")
	}
	if c.MasterKey != "" {
		raw, err := base64.StdEncoding.DecodeString(c.MasterKey)
		if err != nil {
			return fmt.Errorf("master_key must be valid base64")
		}
		if len(raw) != 32 {
			return fmt.Errorf("master_key must decode to 32 bytes")
		}
	}
	if c.PublicURL != "" {
		if _, err := baseurl.Canonicalize(c.PublicURL); err != nil {
			return fmt.Errorf("public_url must be a valid https base URL")
		}
	}
	return nil
}

// Validate checks agent settings.
func (c AgentConfig) Validate() error {
	if c.SampleInterval < MinSampleInterval || c.SampleInterval > MaxSampleInterval {
		return fmt.Errorf("sample_interval must be between %s and %s", MinSampleInterval, MaxSampleInterval)
	}
	if c.ServerURL != "" {
		if err := requireHTTPSURL(c.ServerURL, "server_url"); err != nil {
			return err
		}
	}
	if c.StateDir == "" {
		return fmt.Errorf("state_dir is required")
	}
	day := c.TrafficResetDay
	if day == 0 {
		day = 1
	}
	zone := c.TrafficTimezone
	if zone == "" {
		zone = "UTC"
	}
	if day < 1 || day > 28 {
		return fmt.Errorf("traffic_reset_day must be between 1 and 28")
	}
	if _, err := time.LoadLocation(zone); err != nil {
		return fmt.Errorf("traffic_timezone must be a valid IANA timezone: %w", err)
	}
	return nil
}

// String returns a redacted server config summary suitable for logs (MasterKey never included).
func (c ServerConfig) String() string {
	return fmt.Sprintf("listen_addr=%s db_path=%s public_url=%s master_key_set=%t",
		c.ListenAddr, c.DBPath, c.PublicURL, c.MasterKey != "")
}

// String returns an agent config summary (no secrets).
func (c AgentConfig) String() string {
	return fmt.Sprintf("server_url=%s sample_interval=%s state_dir=%s",
		c.ServerURL, c.SampleInterval, c.StateDir)
}

func applyServerMap(cfg *ServerConfig, m map[string]string) {
	if v, ok := m["listen_addr"]; ok {
		cfg.ListenAddr = v
	}
	if v, ok := m["db_path"]; ok {
		cfg.DBPath = v
	}
	if v, ok := m["master_key"]; ok {
		cfg.MasterKey = v
	}
	if v, ok := m["public_url"]; ok {
		cfg.PublicURL = v
	}
}

func applyServerEnv(cfg *ServerConfig, env map[string]string) {
	if v, ok := env["SM_LISTEN_ADDR"]; ok && v != "" {
		cfg.ListenAddr = v
	}
	if v, ok := env["SM_DB_PATH"]; ok && v != "" {
		cfg.DBPath = v
	}
	if v, ok := env["SM_MASTER_KEY"]; ok && v != "" {
		cfg.MasterKey = v
	}
	if v, ok := env["SM_PUBLIC_URL"]; ok && v != "" {
		cfg.PublicURL = v
	}
}

func applyServerCLI(cfg *ServerConfig, cli ServerOverrides) {
	if cli.ListenAddr != nil {
		cfg.ListenAddr = *cli.ListenAddr
	}
	if cli.DBPath != nil {
		cfg.DBPath = *cli.DBPath
	}
	if cli.MasterKey != nil {
		cfg.MasterKey = *cli.MasterKey
	}
	if cli.PublicURL != nil {
		cfg.PublicURL = *cli.PublicURL
	}
}

func applyAgentMap(cfg *AgentConfig, m map[string]string) {
	if v, ok := m["server_url"]; ok {
		cfg.ServerURL = v
	}
	if v, ok := m["sample_interval"]; ok {
		if d, err := parseDurationSeconds(v); err == nil {
			cfg.SampleInterval = d
		} else {
			// leave for Validate if invalid; store sentinel via zero and re-check later
			// parse error handled by applying invalid zero which fails Validate
			cfg.SampleInterval = 0
		}
	}
	if v, ok := m["state_dir"]; ok {
		cfg.StateDir = v
	}
	if v, ok := m["traffic_reset_day"]; ok {
		day, err := strconv.Atoi(v)
		if err != nil {
			// Invalid integers must fail validation, not silently default.
			cfg.TrafficResetDay = -1
		} else {
			cfg.TrafficResetDay = day
		}
	}
	if v, ok := m["traffic_timezone"]; ok {
		cfg.TrafficTimezone = v
	}
	if v, ok := m["traffic_exclude_names"]; ok {
		cfg.TrafficExcludeNames = v
	}
}

func applyAgentEnv(cfg *AgentConfig, env map[string]string) {
	if v, ok := env["SM_SERVER_URL"]; ok && v != "" {
		cfg.ServerURL = v
	}
	if v, ok := env["SM_SAMPLE_INTERVAL"]; ok && v != "" {
		if d, err := parseDurationSeconds(v); err == nil {
			cfg.SampleInterval = d
		} else {
			cfg.SampleInterval = 0
		}
	}
	if v, ok := env["SM_STATE_DIR"]; ok && v != "" {
		cfg.StateDir = v
	}
	if v, ok := env["SM_TRAFFIC_RESET_DAY"]; ok && v != "" {
		day, err := strconv.Atoi(v)
		if err != nil {
			cfg.TrafficResetDay = -1
		} else {
			cfg.TrafficResetDay = day
		}
	}
	if v, ok := env["SM_TRAFFIC_TIMEZONE"]; ok && v != "" {
		cfg.TrafficTimezone = v
	}
	if v, ok := env["SM_TRAFFIC_EXCLUDE_NAMES"]; ok && v != "" {
		cfg.TrafficExcludeNames = v
	}
}

func applyAgentCLI(cfg *AgentConfig, cli AgentOverrides) {
	if cli.ServerURL != nil {
		cfg.ServerURL = *cli.ServerURL
	}
	if cli.SampleInterval != nil {
		cfg.SampleInterval = *cli.SampleInterval
	}
	if cli.StateDir != nil {
		cfg.StateDir = *cli.StateDir
	}
	if cli.TrafficResetDay != nil {
		cfg.TrafficResetDay = *cli.TrafficResetDay
	}
	if cli.TrafficTimezone != nil {
		cfg.TrafficTimezone = *cli.TrafficTimezone
	}
	if cli.TrafficExcludeNames != nil {
		cfg.TrafficExcludeNames = *cli.TrafficExcludeNames
	}
}

func requireHTTPSURL(raw, field string) error {
	canonical, err := baseurl.Canonicalize(raw)
	if err != nil {
		return fmt.Errorf("%s must be a valid https base URL", field)
	}
	_ = canonical
	return nil
}

// parseDurationSeconds accepts Go duration strings ("15s") or bare integer seconds ("15").
func parseDurationSeconds(v string) (time.Duration, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return 0, fmt.Errorf("empty duration")
	}
	if d, err := time.ParseDuration(v); err == nil {
		return d, nil
	}
	// bare integer seconds
	sec, err := strconv.Atoi(v)
	if err != nil {
		return 0, fmt.Errorf("invalid duration %q", v)
	}
	return time.Duration(sec) * time.Second, nil
}

func environMap() map[string]string {
	out := make(map[string]string)
	for _, e := range os.Environ() {
		k, v, ok := strings.Cut(e, "=")
		if !ok {
			continue
		}
		out[k] = v
	}
	return out
}

// parseFlatYAMLFile reads a limited flat key:value YAML document from path.
func parseFlatYAMLFile(path string, allowedKeys map[string]struct{}) (map[string]string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return parseFlatYAML(string(data), allowedKeys)
}

// ParseFlatYAML parses the strict flat YAML subset shared by the documented
// configuration examples. It accepts keys without an allowlist; configuration
// loaders use their own allowlists and reject all unknown settings.
func ParseFlatYAML(src string) (map[string]string, error) {
	return parseFlatYAML(src, nil)
}

func parseFlatYAML(src string, allowedKeys map[string]struct{}) (map[string]string, error) {
	out := make(map[string]string)
	lines := strings.Split(src, "\n")
	for i, line := range lines {
		lineNo := i + 1
		line = strings.TrimSuffix(line, "\r")
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		if line != trimmed {
			return nil, fmt.Errorf("line %d: indentation is not supported", lineNo)
		}
		if strings.HasPrefix(trimmed, "-") || strings.HasPrefix(trimmed, "?") || strings.HasPrefix(trimmed, "%") || trimmed == "---" || trimmed == "..." {
			return nil, fmt.Errorf("line %d: unsupported YAML syntax", lineNo)
		}

		key, rawValue, ok := strings.Cut(trimmed, ":")
		if !ok {
			return nil, fmt.Errorf("line %d: expected key: scalar", lineNo)
		}
		if key == "" || strings.TrimSpace(key) != key || !isPlainKey(key) {
			return nil, fmt.Errorf("line %d: key must be a plain scalar", lineNo)
		}
		if _, exists := out[key]; exists {
			return nil, fmt.Errorf("line %d: duplicate key %q", lineNo, key)
		}
		if allowedKeys != nil {
			if _, ok := allowedKeys[key]; !ok {
				return nil, fmt.Errorf("line %d: unknown configuration key %q", lineNo, key)
			}
		}

		rawValue = strings.TrimSpace(rawValue)
		if rawValue == "" {
			return nil, fmt.Errorf("line %d: value must be a scalar", lineNo)
		}
		value, err := parsePlainScalar(rawValue)
		if err != nil {
			return nil, fmt.Errorf("line %d: %w", lineNo, err)
		}
		out[key] = value
	}
	return out, nil
}

func isPlainKey(key string) bool {
	for _, r := range key {
		if (r < 'a' || r > 'z') && r != '_' {
			return false
		}
	}
	return true
}

func parsePlainScalar(raw string) (string, error) {
	// Tags, anchors, aliases, block scalars, flow collections, and mapping/list
	// syntax are all deliberately rejected. Quoted scalar strings are accepted
	// only when the complete value is quoted, without YAML escape processing.
	if strings.HasPrefix(raw, "|") || strings.HasPrefix(raw, ">") || strings.HasPrefix(raw, "{") || strings.HasPrefix(raw, "[") {
		return "", fmt.Errorf("unsupported YAML scalar syntax")
	}
	if strings.Contains(raw, " :") || strings.Contains(raw, ": ") {
		return "", fmt.Errorf("unsupported YAML mapping syntax")
	}
	if raw[0] == '"' || raw[0] == '\'' {
		if len(raw) < 2 || raw[len(raw)-1] != raw[0] {
			return "", fmt.Errorf("unterminated quoted scalar")
		}
		value := raw[1 : len(raw)-1]
		if strings.ContainsAny(value, "\r\n") {
			return "", fmt.Errorf("multiline scalar is not supported")
		}
		return value, nil
	}
	if strings.ContainsAny(raw, "\"'") {
		return "", fmt.Errorf("quotes must enclose the complete scalar")
	}
	if idx := strings.Index(raw, " #"); idx >= 0 {
		raw = strings.TrimSpace(raw[:idx])
	}
	if raw == "" {
		return "", fmt.Errorf("value must be a scalar")
	}
	if hasYAMLDirectiveToken(raw) {
		return "", fmt.Errorf("YAML tags, anchors, and aliases are not supported")
	}
	return raw, nil
}

// hasYAMLDirectiveToken detects the YAML tag (!), anchor (&), and alias (*)
// indicators only when they start an unquoted whitespace-delimited token. This
// rejects both leading and trailing directives (for example, "path &name")
// while allowing ordinary URL and filesystem punctuation within scalar values.
func hasYAMLDirectiveToken(raw string) bool {
	for _, token := range strings.Fields(raw) {
		if token == "" {
			continue
		}
		switch token[0] {
		case '!', '&', '*':
			return true
		}
	}
	return false
}
