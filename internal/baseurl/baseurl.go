// Package baseurl validates and canonicalizes enrolled server base URLs.
package baseurl

import (
	"errors"
	"net"
	"net/url"
	"path"
	"strings"
)

// Canonicalize returns a stable HTTPS base URL. It rejects userinfo, query,
// fragment, ambiguous paths, and non-HTTPS schemes.
func Canonicalize(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return "", errors.New("server URL is invalid")
	}
	if !strings.EqualFold(u.Scheme, "https") {
		return "", errors.New("server URL must use https")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" {
		return "", errors.New("server URL must not contain userinfo, query, or fragment")
	}
	trimmedPath := strings.TrimRight(u.Path, "/")
	if u.Path == "/" {
		trimmedPath = ""
	}
	if u.Path != "" && u.Path != "/" && path.Clean(u.Path) != trimmedPath {
		return "", errors.New("server URL contains ambiguous path")
	}
	if strings.Contains(u.Path, "//") {
		return "", errors.New("server URL contains ambiguous path")
	}

	hostname := strings.ToLower(u.Hostname())
	port := u.Port()
	if port == "443" {
		port = ""
	}
	if strings.Contains(hostname, ":") {
		u.Host = "[" + hostname + "]"
		if port != "" {
			u.Host = net.JoinHostPort(hostname, port)
		}
	} else {
		u.Host = hostname
		if port != "" {
			u.Host = net.JoinHostPort(hostname, port)
		}
	}
	u.Scheme = "https"
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawPath = strings.TrimRight(u.RawPath, "/")
	return u.String(), nil
}

// Join appends an absolute endpoint path to a canonical base URL while
// preserving escaped base-path segments and rebuilding RawPath safely.
func Join(base, endpoint string) (string, error) {
	canonical, err := Canonicalize(base)
	if err != nil {
		return "", err
	}
	u, err := url.Parse(canonical)
	if err != nil {
		return "", errors.New("server URL is invalid")
	}
	endpoint = "/" + strings.TrimLeft(endpoint, "/")
	u.Path = strings.TrimRight(u.Path, "/") + endpoint
	if u.RawPath != "" {
		u.RawPath = strings.TrimRight(u.RawPath, "/") + endpoint
	} else {
		u.RawPath = ""
	}
	u.RawQuery = ""
	u.Fragment = ""
	return u.String(), nil
}
