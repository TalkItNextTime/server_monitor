// Package protocol defines the versioned agent enrollment and metrics payloads
// plus validation rules shared by server handlers (and future agents).
package protocol

import (
	"encoding/base64"
	"fmt"
	"math"
	"strings"
	"time"
	"unicode/utf8"
)

// CurrentProtocolVersion is the MetricBatch.ProtocolVersion value accepted by this server.
const CurrentProtocolVersion = 1

// MaxHostnameLen is the maximum accepted hostname length in bytes.
const MaxHostnameLen = 255

// MaxDiskEntries is the maximum number of disk entries in a metric batch.
const MaxDiskEntries = 128

// MaxNICEntries is the maximum number of NIC entries in a metric batch.
const MaxNICEntries = 128

// MaxProbeResults bounds probe results per metric batch.
const MaxProbeResults = 5

// Ed25519PublicKeyBytes is the required decoded length of an agent public key.
const Ed25519PublicKeyBytes = 32

// EnrollmentRequest is the JSON body for POST /v1/agent/enroll.
type EnrollmentRequest struct {
	Token        string `json:"token"`
	PublicKey    string `json:"public_key"`
	Hostname     string `json:"hostname"`
	OS           string `json:"os"`
	Arch         string `json:"arch"`
	AgentVersion string `json:"agent_version"`
}

// CPUMetrics holds CPU utilization fields.
type CPUMetrics struct {
	UsagePercent float64 `json:"usage_percent"`
	// CoreCount is the number of logical CPU cores (from /proc/stat cpuN lines).
	// Zero is allowed when the agent cannot determine core count.
	CoreCount int `json:"core_count"`
}

// MemoryMetrics holds memory utilization fields.
type MemoryMetrics struct {
	TotalBytes     uint64  `json:"total_bytes"`
	UsedBytes      uint64  `json:"used_bytes"`
	AvailableBytes uint64  `json:"available_bytes"`
	UsagePercent   float64 `json:"usage_percent"`
}

// LoadMetrics holds system load averages.
type LoadMetrics struct {
	Load1  float64 `json:"load1"`
	Load5  float64 `json:"load5"`
	Load15 float64 `json:"load15"`
}

// Disk is a single mounted filesystem sample.
type Disk struct {
	Mount        string  `json:"mount"`
	Device       string  `json:"device"`
	FSType       string  `json:"fs_type"`
	TotalBytes   uint64  `json:"total_bytes"`
	UsedBytes    uint64  `json:"used_bytes"`
	FreeBytes    uint64  `json:"free_bytes"`
	UsagePercent float64 `json:"usage_percent"`
}

// NIC is a single network interface sample. Total fields are cumulative kernel
// counters. Per-second fields are rates calculated from consecutive samples.
type NIC struct {
	Name               string   `json:"name"`
	RXBytesTotal       uint64   `json:"rx_bytes_total"`
	TXBytesTotal       uint64   `json:"tx_bytes_total"`
	RXBytesPerSecond   float64  `json:"rx_bytes_per_second"`
	TXBytesPerSecond   float64  `json:"tx_bytes_per_second"`
	RXPacketsTotal     *uint64  `json:"rx_packets_total,omitempty"`
	TXPacketsTotal     *uint64  `json:"tx_packets_total,omitempty"`
	RXPacketsPerSecond *float64 `json:"rx_packets_per_second,omitempty"`
	TXPacketsPerSecond *float64 `json:"tx_packets_per_second,omitempty"`
	RXErrorsTotal      *uint64  `json:"rx_errors_total,omitempty"`
	TXErrorsTotal      *uint64  `json:"tx_errors_total,omitempty"`
}

// NICTraffic is current-cycle usage for one interface.
type NICTraffic struct {
	Name    string `json:"name"`
	RXBytes uint64 `json:"rx_bytes"`
	TXBytes uint64 `json:"tx_bytes"`
}

// Traffic is optional persisted current-cycle traffic accounting.
type Traffic struct {
	CycleKey string       `json:"cycle_key"`
	ResetDay int          `json:"reset_day"`
	Timezone string       `json:"timezone"`
	RXBytes  uint64       `json:"rx_bytes"`
	TXBytes  uint64       `json:"tx_bytes"`
	NICs     []NICTraffic `json:"nics,omitempty"`
}

// ProbeResult is one TCP probe outcome. RTTMillis is nil when the connect failed.
type ProbeResult struct {
	TargetID  string   `json:"target_id"`
	RTTMillis *float64 `json:"rtt_ms,omitempty"`
}

// ProbeTargetHint is one probe destination pushed to an agent via config_hint.
// It is configuration (not a command); the agent only ever TCP-dials Address.
type ProbeTargetHint struct {
	ID      string `json:"id"`
	Address string `json:"address"`
}

// MetricBatch is the JSON body for POST /v1/agent/metrics.
type MetricBatch struct {
	ProtocolVersion int           `json:"protocol_version"`
	AgentID         string        `json:"agent_id"`
	Timestamp       time.Time     `json:"timestamp"`
	Sequence        uint64        `json:"sequence"`
	CPU             CPUMetrics    `json:"cpu"`
	Memory          MemoryMetrics `json:"memory"`
	Load            LoadMetrics   `json:"load"`
	UptimeSeconds   uint64        `json:"uptime_seconds"`
	ProcessCount    uint64        `json:"process_count"`
	Disks           []Disk        `json:"disks"`
	NICs            []NIC         `json:"nics"`
	Traffic         *Traffic      `json:"traffic,omitempty"`
	Probes          []ProbeResult `json:"probes,omitempty"`
}

// ValidationError is a structured field validation failure.
type ValidationError struct {
	Field   string
	Message string
}

func (e *ValidationError) Error() string {
	if e.Field == "" {
		return e.Message
	}
	return e.Field + ": " + e.Message
}

// ValidateEnrollmentRequest checks enrollment fields. Opaque free-form fields
// (os/arch/agent_version) are bounded and required as non-empty strings.
func ValidateEnrollmentRequest(r *EnrollmentRequest) error {
	if r == nil {
		return &ValidationError{Message: "request is required"}
	}
	if strings.TrimSpace(r.Token) == "" {
		return &ValidationError{Field: "token", Message: "required"}
	}
	host := strings.TrimSpace(r.Hostname)
	if host == "" {
		return &ValidationError{Field: "hostname", Message: "required"}
	}
	if utf8.RuneCountInString(host) > MaxHostnameLen || len(host) > MaxHostnameLen {
		return &ValidationError{Field: "hostname", Message: fmt.Sprintf("must be <= %d bytes", MaxHostnameLen)}
	}
	if err := validatePublicKey(r.PublicKey); err != nil {
		return err
	}
	if strings.TrimSpace(r.OS) == "" {
		return &ValidationError{Field: "os", Message: "required"}
	}
	if len(r.OS) > 64 {
		return &ValidationError{Field: "os", Message: "must be <= 64 bytes"}
	}
	if strings.TrimSpace(r.Arch) == "" {
		return &ValidationError{Field: "arch", Message: "required"}
	}
	if len(r.Arch) > 64 {
		return &ValidationError{Field: "arch", Message: "must be <= 64 bytes"}
	}
	if strings.TrimSpace(r.AgentVersion) == "" {
		return &ValidationError{Field: "agent_version", Message: "required"}
	}
	if len(r.AgentVersion) > 64 {
		return &ValidationError{Field: "agent_version", Message: "must be <= 64 bytes"}
	}
	return nil
}

func validatePublicKey(pk string) error {
	pk = strings.TrimSpace(pk)
	if pk == "" {
		return &ValidationError{Field: "public_key", Message: "required"}
	}
	raw, err := base64.StdEncoding.DecodeString(pk)
	if err != nil {
		// also accept raw URL encoding without padding variants commonly used
		raw, err = base64.RawStdEncoding.DecodeString(pk)
		if err != nil {
			return &ValidationError{Field: "public_key", Message: "must be base64-encoded Ed25519 public key"}
		}
	}
	if len(raw) != Ed25519PublicKeyBytes {
		return &ValidationError{Field: "public_key", Message: fmt.Sprintf("must decode to %d bytes", Ed25519PublicKeyBytes)}
	}
	return nil
}

// DecodePublicKey returns the raw 32-byte Ed25519 public key after validation.
func DecodePublicKey(pk string) ([]byte, error) {
	if err := validatePublicKey(pk); err != nil {
		return nil, err
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(pk))
	if err != nil {
		raw, err = base64.RawStdEncoding.DecodeString(strings.TrimSpace(pk))
		if err != nil {
			return nil, &ValidationError{Field: "public_key", Message: "must be base64-encoded Ed25519 public key"}
		}
	}
	return raw, nil
}

// ValidateMetricBatch checks metric payload invariants.
func ValidateMetricBatch(b *MetricBatch) error {
	if b == nil {
		return &ValidationError{Message: "request is required"}
	}
	if b.ProtocolVersion != CurrentProtocolVersion {
		return &ValidationError{Field: "protocol_version", Message: fmt.Sprintf("must be %d", CurrentProtocolVersion)}
	}
	if strings.TrimSpace(b.AgentID) == "" {
		return &ValidationError{Field: "agent_id", Message: "required"}
	}
	if len(b.AgentID) > 64 {
		return &ValidationError{Field: "agent_id", Message: "must be <= 64 bytes"}
	}
	if b.Timestamp.IsZero() {
		return &ValidationError{Field: "timestamp", Message: "required"}
	}
	if err := requireFiniteNonNeg("cpu.usage_percent", b.CPU.UsagePercent); err != nil {
		return err
	}
	if err := requirePercent("cpu.usage_percent", b.CPU.UsagePercent); err != nil {
		return err
	}
	if b.CPU.CoreCount < 0 {
		return &ValidationError{Field: "cpu.core_count", Message: "must be >= 0"}
	}
	if err := requireFiniteNonNeg("memory.usage_percent", b.Memory.UsagePercent); err != nil {
		return err
	}
	if err := requirePercent("memory.usage_percent", b.Memory.UsagePercent); err != nil {
		return err
	}
	if err := requireFiniteNonNeg("load.load1", b.Load.Load1); err != nil {
		return err
	}
	if err := requireFiniteNonNeg("load.load5", b.Load.Load5); err != nil {
		return err
	}
	if err := requireFiniteNonNeg("load.load15", b.Load.Load15); err != nil {
		return err
	}
	if b.Disks == nil {
		b.Disks = []Disk{}
	}
	if b.NICs == nil {
		b.NICs = []NIC{}
	}
	if len(b.Disks) > MaxDiskEntries {
		return &ValidationError{Field: "disks", Message: fmt.Sprintf("must have <= %d entries", MaxDiskEntries)}
	}
	if len(b.NICs) > MaxNICEntries {
		return &ValidationError{Field: "nics", Message: fmt.Sprintf("must have <= %d entries", MaxNICEntries)}
	}
	diskMounts := make(map[string]struct{}, len(b.Disks))
	for i, d := range b.Disks {
		prefix := fmt.Sprintf("disks[%d]", i)
		mount := strings.TrimSpace(d.Mount)
		if mount == "" {
			return &ValidationError{Field: prefix + ".mount", Message: "required"}
		}
		if _, duplicate := diskMounts[mount]; duplicate {
			return &ValidationError{Field: prefix + ".mount", Message: "must be unique"}
		}
		diskMounts[mount] = struct{}{}
		if len(d.Mount) > 512 {
			return &ValidationError{Field: prefix + ".mount", Message: "must be <= 512 bytes"}
		}
		if len(d.Device) > 512 {
			return &ValidationError{Field: prefix + ".device", Message: "must be <= 512 bytes"}
		}
		if len(d.FSType) > 64 {
			return &ValidationError{Field: prefix + ".fs_type", Message: "must be <= 64 bytes"}
		}
		if err := requireFiniteNonNeg(prefix+".usage_percent", d.UsagePercent); err != nil {
			return err
		}
		if err := requirePercent(prefix+".usage_percent", d.UsagePercent); err != nil {
			return err
		}
	}
	for i, n := range b.NICs {
		prefix := fmt.Sprintf("nics[%d]", i)
		if strings.TrimSpace(n.Name) == "" {
			return &ValidationError{Field: prefix + ".name", Message: "required"}
		}
		if len(n.Name) > 128 {
			return &ValidationError{Field: prefix + ".name", Message: "must be <= 128 bytes"}
		}
		for field, v := range map[string]float64{
			"rx_bytes_per_second": n.RXBytesPerSecond,
			"tx_bytes_per_second": n.TXBytesPerSecond,
		} {
			if err := requireFiniteNonNeg(prefix+"."+field, v); err != nil {
				return err
			}
		}
		for field, v := range map[string]*float64{
			"rx_packets_per_second": n.RXPacketsPerSecond,
			"tx_packets_per_second": n.TXPacketsPerSecond,
		} {
			if v != nil {
				if err := requireFiniteNonNeg(prefix+"."+field, *v); err != nil {
					return err
				}
			}
		}
	}
	if b.Traffic != nil {
		if err := validateTraffic(b.Traffic); err != nil {
			return err
		}
	}
	if len(b.Probes) > MaxProbeResults {
		return &ValidationError{Field: "probes", Message: fmt.Sprintf("must have <= %d entries", MaxProbeResults)}
	}
	for i, p := range b.Probes {
		prefix := fmt.Sprintf("probes[%d]", i)
		if strings.TrimSpace(p.TargetID) == "" {
			return &ValidationError{Field: prefix + ".target_id", Message: "required"}
		}
		if len(p.TargetID) > 64 {
			return &ValidationError{Field: prefix + ".target_id", Message: "must be <= 64 bytes"}
		}
		if p.RTTMillis != nil {
			if err := requireFiniteNonNeg(prefix+".rtt_ms", *p.RTTMillis); err != nil {
				return err
			}
		}
	}

	return nil
}

func validateTraffic(tr *Traffic) error {
	if tr.ResetDay < 1 || tr.ResetDay > 28 {
		return &ValidationError{Field: "traffic.reset_day", Message: "must be between 1 and 28"}
	}
	if strings.TrimSpace(tr.Timezone) == "" {
		return &ValidationError{Field: "traffic.timezone", Message: "required"}
	}
	loc, err := time.LoadLocation(tr.Timezone)
	if err != nil || loc.String() != tr.Timezone {
		return &ValidationError{Field: "traffic.timezone", Message: "must be a valid IANA timezone"}
	}
	if strings.TrimSpace(tr.CycleKey) == "" {
		return &ValidationError{Field: "traffic.cycle_key", Message: "required"}
	}
	if !strings.HasSuffix(tr.CycleKey, "@"+tr.Timezone) {
		return &ValidationError{Field: "traffic.cycle_key", Message: "must end with @timezone"}
	}
	if tr.NICs == nil {
		tr.NICs = []NICTraffic{}
	}
	if len(tr.NICs) > MaxNICEntries {
		return &ValidationError{Field: "traffic.nics", Message: fmt.Sprintf("must have <= %d entries", MaxNICEntries)}
	}
	seen := make(map[string]struct{}, len(tr.NICs))
	var rx, tx uint64
	for i, n := range tr.NICs {
		prefix := fmt.Sprintf("traffic.nics[%d]", i)
		name := strings.TrimSpace(n.Name)
		if name == "" || len(n.Name) > 128 {
			return &ValidationError{Field: prefix + ".name", Message: "must be non-empty and <= 128 bytes"}
		}
		if _, dup := seen[n.Name]; dup {
			return &ValidationError{Field: prefix + ".name", Message: "must be unique"}
		}
		seen[n.Name] = struct{}{}
		if math.MaxUint64-rx < n.RXBytes || math.MaxUint64-tx < n.TXBytes {
			return &ValidationError{Field: "traffic.nics", Message: "usage totals overflow"}
		}
		rx += n.RXBytes
		tx += n.TXBytes
	}
	if len(tr.NICs) > 0 && (rx != tr.RXBytes || tx != tr.TXBytes) {
		return &ValidationError{Field: "traffic", Message: "totals must equal per-NIC usage"}
	}
	return nil
}

func requireFiniteNonNeg(field string, v float64) error {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return &ValidationError{Field: field, Message: "must be a finite number"}
	}
	if v < 0 {
		return &ValidationError{Field: field, Message: "must be >= 0"}
	}
	return nil
}

func requirePercent(field string, v float64) error {
	if v > 100 {
		return &ValidationError{Field: field, Message: "must be <= 100"}
	}
	return nil
}
