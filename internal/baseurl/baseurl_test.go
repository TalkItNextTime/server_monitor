package baseurl

import "testing"

func TestCanonicalizeHTTPSBase(t *testing.T) {
	tests := []struct {
		in   string
		want string
	}{
		{"HTTPS://Example.COM:443/", "https://example.com"},
		{"https://Example.COM/base/", "https://example.com/base"},
		{"https://Example.COM:8443/base", "https://example.com:8443/base"},
		{"https://[2001:DB8::1]:443/", "https://[2001:db8::1]"},
		{"https://example.com/a%2Fb/", "https://example.com/a%2Fb"},
	}
	for _, tt := range tests {
		got, err := Canonicalize(tt.in)
		if err != nil {
			t.Fatalf("Canonicalize(%q): %v", tt.in, err)
		}
		if got != tt.want {
			t.Errorf("Canonicalize(%q)=%q want %q", tt.in, got, tt.want)
		}
	}
}

func TestCanonicalizeRejectsUnsafeBase(t *testing.T) {
	for _, in := range []string{
		"http://example.com",
		"https://user:pass@example.com",
		"https://example.com/?x=1",
		"https://example.com/#frag",
		"https://example.com/%zz",
		"https://example.com//double",
		"https://example.com/base/../other",
		"https://example.com",
	} {
		_, err := Canonicalize(in)
		if in == "https://example.com" {
			if err != nil {
				t.Errorf("valid %q: %v", in, err)
			}
			continue
		}
		if err == nil {
			t.Errorf("Canonicalize(%q) unexpectedly succeeded", in)
		}
	}
}

func TestJoinEndpointRebuildsRawPath(t *testing.T) {
	base, err := Canonicalize("https://EXAMPLE.com/a%2Fb/")
	if err != nil {
		t.Fatal(err)
	}
	got, err := Join(base, "/v1/agent/metrics")
	if err != nil {
		t.Fatal(err)
	}
	if got != "https://example.com/a%2Fb/v1/agent/metrics" {
		t.Fatalf("got %q", got)
	}
}
