package protocol

import (
	"encoding/base64"
	"fmt"
	"math"
	"strings"
	"testing"
	"time"
)

func validPubKey() string {
	raw := make([]byte, 32)
	for i := range raw {
		raw[i] = byte(i)
	}
	return base64.StdEncoding.EncodeToString(raw)
}

func TestValidateEnrollmentRequestOK(t *testing.T) {
	req := &EnrollmentRequest{
		Token:        "tok",
		PublicKey:    validPubKey(),
		Hostname:     "host-1",
		OS:           "linux",
		Arch:         "amd64",
		AgentVersion: "1.0.0",
	}
	if err := ValidateEnrollmentRequest(req); err != nil {
		t.Fatalf("unexpected: %v", err)
	}
}

func TestValidateEnrollmentRequestRequired(t *testing.T) {
	base := EnrollmentRequest{
		Token: "t", PublicKey: validPubKey(), Hostname: "h",
		OS: "linux", Arch: "amd64", AgentVersion: "1",
	}
	cases := []struct {
		name string
		mut  func(*EnrollmentRequest)
	}{
		{"nil", nil},
		{"token", func(r *EnrollmentRequest) { r.Token = "  " }},
		{"hostname", func(r *EnrollmentRequest) { r.Hostname = "" }},
		{"public_key empty", func(r *EnrollmentRequest) { r.PublicKey = "" }},
		{"public_key bad b64", func(r *EnrollmentRequest) { r.PublicKey = "!!!" }},
		{"public_key wrong len", func(r *EnrollmentRequest) {
			r.PublicKey = base64.StdEncoding.EncodeToString([]byte("short"))
		}},
		{"os", func(r *EnrollmentRequest) { r.OS = "" }},
		{"arch", func(r *EnrollmentRequest) { r.Arch = "" }},
		{"agent_version", func(r *EnrollmentRequest) { r.AgentVersion = "" }},
		{"hostname too long", func(r *EnrollmentRequest) { r.Hostname = strings.Repeat("a", MaxHostnameLen+1) }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if tc.mut == nil {
				if err := ValidateEnrollmentRequest(nil); err == nil {
					t.Fatal("expected error")
				}
				return
			}
			r := base
			tc.mut(&r)
			if err := ValidateEnrollmentRequest(&r); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func TestValidateMetricBatchOK(t *testing.T) {
	b := &MetricBatch{
		ProtocolVersion: 1,
		AgentID:         "agent-1",
		Timestamp:       time.Now().UTC(),
		Sequence:        1,
		CPU:             CPUMetrics{UsagePercent: 10, CoreCount: 4},
		Memory:          MemoryMetrics{TotalBytes: 100, UsedBytes: 40, AvailableBytes: 60, UsagePercent: 40},
		Load:            LoadMetrics{Load1: 0.1, Load5: 0.2, Load15: 0.3},
		UptimeSeconds:   100,
		ProcessCount:    50,
		Disks: []Disk{{
			Mount: "/", Device: "/dev/sda1", FSType: "ext4",
			TotalBytes: 1000, UsedBytes: 100, FreeBytes: 900, UsagePercent: 10,
		}},
		NICs: []NIC{{
			Name:               "eth0",
			RXBytesTotal:       100,
			TXBytesTotal:       200,
			RXBytesPerSecond:   10,
			TXBytesPerSecond:   20,
			RXPacketsTotal:     uint64Ptr(1),
			TXPacketsTotal:     uint64Ptr(2),
			RXPacketsPerSecond: float64Ptr(0.1),
			TXPacketsPerSecond: float64Ptr(0.2),
			RXErrorsTotal:      uint64Ptr(0),
			TXErrorsTotal:      uint64Ptr(1),
		}},
	}
	if err := ValidateMetricBatch(b); err != nil {
		t.Fatalf("unexpected: %v", err)
	}
	b.Traffic = &Traffic{CycleKey: "2026-01-01@UTC", ResetDay: 1, Timezone: "UTC", RXBytes: 5, TXBytes: 6, NICs: []NICTraffic{{Name: "eth0", RXBytes: 5, TXBytes: 6}}}
	if err := ValidateMetricBatch(b); err != nil {
		t.Fatalf("traffic unexpected: %v", err)
	}
}

func TestValidateMetricBatchRejects(t *testing.T) {
	base := func() *MetricBatch {
		return &MetricBatch{
			ProtocolVersion: 1,
			AgentID:         "a",
			Timestamp:       time.Unix(1, 0).UTC(),
			CPU:             CPUMetrics{UsagePercent: 0},
			Memory:          MemoryMetrics{},
			Load:            LoadMetrics{},
			Disks:           []Disk{},
			NICs:            []NIC{},
		}
	}
	cases := []struct {
		name string
		mut  func(*MetricBatch)
	}{
		{"protocol", func(b *MetricBatch) { b.ProtocolVersion = 2 }},
		{"agent_id", func(b *MetricBatch) { b.AgentID = "" }},
		{"timestamp", func(b *MetricBatch) { b.Timestamp = time.Time{} }},
		{"cpu nan", func(b *MetricBatch) { b.CPU.UsagePercent = math.NaN() }},
		{"cpu neg", func(b *MetricBatch) { b.CPU.UsagePercent = -1 }},
		{"cpu over 100", func(b *MetricBatch) { b.CPU.UsagePercent = 100.1 }},
		{"cpu core neg", func(b *MetricBatch) { b.CPU.CoreCount = -1 }},
		{"memory over 100", func(b *MetricBatch) { b.Memory.UsagePercent = 101 }},
		{"load inf", func(b *MetricBatch) { b.Load.Load1 = math.Inf(1) }},
		{"too many disks", func(b *MetricBatch) {
			b.Disks = make([]Disk, MaxDiskEntries+1)
			for i := range b.Disks {
				b.Disks[i] = Disk{Mount: "/"}
			}
		}},
		{"too many nics", func(b *MetricBatch) {
			b.NICs = make([]NIC, MaxNICEntries+1)
			for i := range b.NICs {
				b.NICs[i] = NIC{Name: "n"}
			}
		}},
		{"disk mount", func(b *MetricBatch) { b.Disks = []Disk{{}} }},
		{"duplicate disk mount", func(b *MetricBatch) { b.Disks = []Disk{{Mount: "/data"}, {Mount: "/data"}} }},
		{"nic name", func(b *MetricBatch) { b.NICs = []NIC{{}} }},
		{"nic rx bytes rate nan", func(b *MetricBatch) {
			b.NICs = []NIC{{Name: "n", RXBytesPerSecond: math.NaN()}}
		}},
		{"nic tx packet rate negative", func(b *MetricBatch) {
			b.NICs = []NIC{{Name: "n", TXPacketsPerSecond: float64Ptr(-1)}}
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			b := base()
			tc.mut(b)
			if err := ValidateMetricBatch(b); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func uint64Ptr(v uint64) *uint64 { return &v }

func float64Ptr(v float64) *float64 { return &v }

func TestDecodePublicKey(t *testing.T) {
	pk := validPubKey()
	raw, err := DecodePublicKey(pk)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) != 32 {
		t.Fatalf("len=%d", len(raw))
	}
}

func TestValidateMetricBatchTraffic(t *testing.T) {
	base := func() *MetricBatch {
		return &MetricBatch{
			ProtocolVersion: 1,
			AgentID:         "a",
			Timestamp:       time.Unix(1, 0).UTC(),
			CPU:             CPUMetrics{UsagePercent: 0},
			Memory:          MemoryMetrics{},
			Load:            LoadMetrics{},
			Disks:           []Disk{},
			NICs:            []NIC{},
		}
	}
	ok := base()
	ok.Traffic = &Traffic{
		CycleKey: "2026-01-01@UTC",
		ResetDay: 1,
		Timezone: "UTC",
		RXBytes:  3,
		TXBytes:  4,
		NICs:     []NICTraffic{{Name: "eth0", RXBytes: 3, TXBytes: 4}},
	}
	if err := ValidateMetricBatch(ok); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name string
		mut  func(*MetricBatch)
	}{
		{"reset day", func(b *MetricBatch) {
			b.Traffic = &Traffic{CycleKey: "2026-01-01@UTC", ResetDay: 0, Timezone: "UTC"}
		}},
		{"timezone", func(b *MetricBatch) {
			b.Traffic = &Traffic{CycleKey: "2026-01-01@UTC", ResetDay: 1, Timezone: "Not/AZone"}
		}},
		{"cycle suffix", func(b *MetricBatch) {
			b.Traffic = &Traffic{CycleKey: "2026-01-01", ResetDay: 1, Timezone: "UTC"}
		}},
		{"totals mismatch", func(b *MetricBatch) {
			b.Traffic = &Traffic{
				CycleKey: "2026-01-01@UTC", ResetDay: 1, Timezone: "UTC",
				RXBytes: 1, TXBytes: 1,
				NICs: []NICTraffic{{Name: "eth0", RXBytes: 2, TXBytes: 1}},
			}
		}},
		{"duplicate nic", func(b *MetricBatch) {
			b.Traffic = &Traffic{
				CycleKey: "2026-01-01@UTC", ResetDay: 1, Timezone: "UTC",
				RXBytes: 2, TXBytes: 2,
				NICs: []NICTraffic{{Name: "eth0", RXBytes: 1, TXBytes: 1}, {Name: "eth0", RXBytes: 1, TXBytes: 1}},
			}
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			b := base()
			tc.mut(b)
			if err := ValidateMetricBatch(b); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func TestValidateMetricBatchProbesOptional(t *testing.T) {
	base := func() MetricBatch { // construct a known-valid batch
		return MetricBatch{
			ProtocolVersion: CurrentProtocolVersion,
			AgentID:         "agent-1",
			Timestamp:       time.Now().UTC(),
			CPU:             CPUMetrics{UsagePercent: 10, CoreCount: 4},
			Memory:          MemoryMetrics{TotalBytes: 100, UsedBytes: 50, AvailableBytes: 50, UsagePercent: 50},
			Load:            LoadMetrics{Load1: 0.1, Load5: 0.2, Load15: 0.3},
			Disks:           []Disk{},
			NICs:            []NIC{},
		}
	}

	// no probes → valid
	b := base()
	if err := ValidateMetricBatch(&b); err != nil {
		t.Fatalf("no probes should pass: %v", err)
	}

	// valid probes
	b = base()
	rtt := 12.3
	b.Probes = []ProbeResult{{TargetID: "t1", RTTMillis: &rtt}, {TargetID: "t2", RTTMillis: nil}}
	if err := ValidateMetricBatch(&b); err != nil {
		t.Fatalf("valid probes should pass: %v", err)
	}

	// too many probes
	b = base()
	b.Probes = make([]ProbeResult, MaxProbeResults+1)
	for i := range b.Probes {
		b.Probes[i] = ProbeResult{TargetID: fmt.Sprintf("t%d", i)}
	}
	if err := ValidateMetricBatch(&b); err == nil {
		t.Fatal("over-limit probes must fail")
	}

	// empty target id
	b = base()
	b.Probes = []ProbeResult{{TargetID: ""}}
	if err := ValidateMetricBatch(&b); err == nil {
		t.Fatal("empty target_id must fail")
	}

	// negative rtt
	b = base()
	neg := -1.0
	b.Probes = []ProbeResult{{TargetID: "t1", RTTMillis: &neg}}
	if err := ValidateMetricBatch(&b); err == nil {
		t.Fatal("negative rtt must fail")
	}

	// NaN rtt
	b = base()
	nan := math.NaN()
	b.Probes = []ProbeResult{{TargetID: "t1", RTTMillis: &nan}}
	if err := ValidateMetricBatch(&b); err == nil {
		t.Fatal("NaN rtt must fail")
	}
}
