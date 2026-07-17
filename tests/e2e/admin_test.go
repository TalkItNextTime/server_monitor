// Admin session helper for e2e tests: initializes the single admin, logs in
// through the real endpoint, and issues cookie+CSRF-authenticated requests.
package e2e_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/server-monitor/server-monitor/internal/server/adminauth"
	"github.com/server-monitor/server-monitor/internal/server/auth"
)

const e2eAdminPassword = "e2e-admin-password-123"

type adminSession struct {
	h         *harness
	sessionTk string
	csrfTk    string
}

// loginAdmin initializes the admin account (once) and logs in via the HTTP API.
func (h *harness) loginAdmin(t *testing.T) *adminSession {
	t.Helper()
	svc := &adminauth.Service{Store: h.store}
	if err := svc.InitAdmin(context.Background(), e2eAdminPassword, "e2e"); err != nil {
		// A second login in the same harness reuses the existing admin.
		if !strings.Contains(err.Error(), "exists") && !strings.Contains(err.Error(), "already") {
			t.Fatalf("init admin: %v", err)
		}
	}

	body := strings.NewReader(`{"password":"` + e2eAdminPassword + `"}`)
	req, err := http.NewRequest(http.MethodPost, h.server.URL+"/api/v1/auth/login", body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := h.client.Do(req)
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 16<<10))
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login expected 200, got %d: %s", resp.StatusCode, data)
	}
	s := &adminSession{h: h}
	for _, c := range resp.Cookies() {
		switch c.Name {
		case auth.SessionCookieName:
			s.sessionTk = c.Value
		case auth.CSRFCookieName:
			s.csrfTk = c.Value
		}
	}
	if s.sessionTk == "" || s.csrfTk == "" {
		t.Fatalf("login did not set both cookies (session=%v csrf=%v)", s.sessionTk != "", s.csrfTk != "")
	}
	return s
}

func (s *adminSession) do(t *testing.T, method, path, body string) (int, string) {
	t.Helper()
	var rd io.Reader
	if body != "" {
		rd = strings.NewReader(body)
	}
	req, err := http.NewRequest(method, s.h.server.URL+path, rd)
	if err != nil {
		t.Fatal(err)
	}
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: s.sessionTk})
	req.AddCookie(&http.Cookie{Name: auth.CSRFCookieName, Value: s.csrfTk})
	if method != http.MethodGet && method != http.MethodHead {
		req.Header.Set(auth.CSRFHeader, s.csrfTk)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := s.h.client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return resp.StatusCode, string(data)
}

func (s *adminSession) get(t *testing.T, path string) (int, string) {
	t.Helper()
	return s.do(t, http.MethodGet, path, "")
}

func (s *adminSession) post(t *testing.T, path, body string) (int, string) {
	t.Helper()
	return s.do(t, http.MethodPost, path, body)
}

// getJSON asserts 200 and decodes the response into out.
func (s *adminSession) getJSON(t *testing.T, path string, out any) {
	t.Helper()
	status, body := s.get(t, path)
	if status != http.StatusOK {
		t.Fatalf("GET %s: expected 200, got %d: %s", path, status, body)
	}
	if err := json.Unmarshal([]byte(body), out); err != nil {
		t.Fatalf("GET %s: decode: %v (%s)", path, err, body)
	}
}
