// Package logging provides a minimal structured JSON logger writing to stderr.
//
// Log records never intentionally include secret material (master keys, credentials,
// enrollment tokens). Callers must avoid placing secrets in message or field values.
package logging

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"reflect"
	"strings"
	"sync"
	"time"
)

// Level is a severity level for log records.
type Level int

// Supported log levels ordered by severity.
const (
	LevelDebug Level = iota
	LevelInfo
	LevelWarn
	LevelError
)

// ParseLevel converts a case-insensitive level name to Level.
func ParseLevel(s string) (Level, error) {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "debug":
		return LevelDebug, nil
	case "info", "":
		return LevelInfo, nil
	case "warn", "warning":
		return LevelWarn, nil
	case "error":
		return LevelError, nil
	default:
		return LevelInfo, fmt.Errorf("unknown log level %q", s)
	}
}

// String returns the canonical lowercase representation of l.
func (l Level) String() string {
	switch l {
	case LevelDebug:
		return "debug"
	case LevelInfo:
		return "info"
	case LevelWarn:
		return "warn"
	case LevelError:
		return "error"
	default:
		return "info"
	}
}

// Logger emits structured JSON log lines.
type Logger struct {
	mu     sync.Mutex
	out    io.Writer
	level  Level
	fields map[string]any
}

// New creates a Logger writing JSON lines to w (defaults to stderr when nil).
func New(level Level, w io.Writer) *Logger {
	if w == nil {
		w = os.Stderr
	}
	return &Logger{out: w, level: level, fields: map[string]any{}}
}

// With returns a child logger that always includes the given fields.
// Field values must not contain secrets.
func (l *Logger) With(fields map[string]any) *Logger {
	child := &Logger{
		out:    l.out,
		level:  l.level,
		fields: make(map[string]any, len(l.fields)+len(fields)),
	}
	for k, v := range l.fields {
		child.fields[k] = v
	}
	for k, v := range fields {
		child.fields[k] = v
	}
	return child
}

// Debug logs at debug level.
func (l *Logger) Debug(msg string, fields map[string]any) { l.log(LevelDebug, msg, fields) }

// Info logs at info level.
func (l *Logger) Info(msg string, fields map[string]any) { l.log(LevelInfo, msg, fields) }

// Warn logs at warn level.
func (l *Logger) Warn(msg string, fields map[string]any) { l.log(LevelWarn, msg, fields) }

// Error logs at error level. err is attached under key "error" as a string;
// callers must ensure err.Error() does not embed secrets.
func (l *Logger) Error(msg string, err error, fields map[string]any) {
	if fields == nil {
		fields = map[string]any{}
	} else {
		// copy to avoid mutating caller map
		cp := make(map[string]any, len(fields)+1)
		for k, v := range fields {
			cp[k] = v
		}
		fields = cp
	}
	if err != nil {
		fields["error"] = err.Error()
	}
	l.log(LevelError, msg, fields)
}

func isSensitiveKey(key string) bool {
	key = strings.ToLower(strings.TrimSpace(key))
	key = strings.NewReplacer("-", "", "_", "", ".", "", " ", "").Replace(key)
	for _, marker := range []string{
		"token",
		"credential",
		"secret",
		"password",
		"authorization",
		"masterkey",
		"apikey",
		"webhookurl",
	} {
		if strings.Contains(key, marker) {
			return true
		}
	}
	return false
}

// redactValue recursively redacts values whose map key is recognized as sensitive.
// Keys are matched case-insensitively; ordinary metric names and values are preserved.
func redactValue(key string, value any) any {
	if isSensitiveKey(key) {
		return "[redacted]"
	}
	return redactNested(value)
}

func redactNested(value any) any {
	return redactReflect(reflect.ValueOf(value), make(map[visit]bool))
}

type visit struct {
	typ reflect.Type
	ptr uintptr
}

func redactReflect(value reflect.Value, seen map[visit]bool) any {
	if !value.IsValid() {
		return nil
	}

	switch value.Kind() {
	case reflect.Interface:
		if value.IsNil() {
			return nil
		}
		return redactReflect(value.Elem(), seen)
	case reflect.Ptr:
		if value.IsNil() {
			return nil
		}
		identity := visit{typ: value.Type(), ptr: value.Pointer()}
		if seen[identity] {
			return "[recursive value omitted]"
		}
		seen[identity] = true
		defer delete(seen, identity)
		return redactReflect(value.Elem(), seen)
	case reflect.Map:
		if value.IsNil() {
			return nil
		}
		identity := visit{typ: value.Type(), ptr: value.Pointer()}
		if seen[identity] {
			return "[recursive value omitted]"
		}
		seen[identity] = true
		defer delete(seen, identity)

		// JSON object keys must be strings. Preserve a map form that json.Marshal
		// can encode while redacting by the original string key.
		if value.Type().Key().Kind() == reflect.String {
			out := make(map[string]any, value.Len())
			iter := value.MapRange()
			for iter.Next() {
				key := iter.Key().String()
				if isSensitiveKey(key) {
					out[key] = "[redacted]"
				} else {
					out[key] = redactReflect(iter.Value(), seen)
				}
			}
			return out
		}
		return value.Interface()
	case reflect.Slice, reflect.Array:
		if value.Kind() == reflect.Slice && value.IsNil() {
			return nil
		}
		if value.Kind() == reflect.Slice {
			identity := visit{typ: value.Type(), ptr: value.Pointer()}
			if identity.ptr != 0 {
				if seen[identity] {
					return "[recursive value omitted]"
				}
				seen[identity] = true
				defer delete(seen, identity)
			}
		}
		out := make([]any, value.Len())
		for i := 0; i < value.Len(); i++ {
			out[i] = redactReflect(value.Index(i), seen)
		}
		return out
	case reflect.Struct:
		return redactStruct(value, seen)
	default:
		if value.CanInterface() {
			return value.Interface()
		}
		return nil
	}
}

func redactStruct(value reflect.Value, seen map[visit]bool) any {
	out := make(map[string]any)
	typ := value.Type()
	for i := 0; i < value.NumField(); i++ {
		fieldDef := typ.Field(i)
		// Unexported fields cannot be JSON-marshaled and may not be safely read.
		if fieldDef.PkgPath != "" {
			continue
		}
		jsonName, omit := jsonFieldName(fieldDef)
		if omit {
			continue
		}
		field := value.Field(i)
		if isSensitiveKey(fieldDef.Name) || isSensitiveKey(jsonName) {
			out[jsonName] = "[redacted]"
			continue
		}
		out[jsonName] = redactReflect(field, seen)
	}
	return out
}

// jsonFieldName returns the JSON output name for field. Fields tagged json:"-"
// are omitted, and fields without an explicit tag retain their Go field name,
// matching encoding/json's default naming behavior.
func jsonFieldName(field reflect.StructField) (name string, omit bool) {
	tag := field.Tag.Get("json")
	if tag == "-" {
		return "", true
	}
	name, _, _ = strings.Cut(tag, ",")
	if name == "" {
		name = field.Name
	}
	return name, false
}

func (l *Logger) log(level Level, msg string, fields map[string]any) {
	if level < l.level {
		return
	}
	rec := make(map[string]any, 4+len(l.fields)+len(fields))
	rec["ts"] = time.Now().UTC().Format(time.RFC3339Nano)
	rec["level"] = level.String()
	rec["msg"] = msg
	for k, v := range l.fields {
		rec[k] = redactValue(k, v)
	}
	for k, v := range fields {
		rec[k] = redactValue(k, v)
	}

	b, err := json.Marshal(rec)
	if err != nil {
		// last-resort plain line; never include original fields that failed to marshal secrets
		b = []byte(fmt.Sprintf(`{"level":%q,"msg":%q,"error":"log_marshal_failed"}`, level.String(), msg))
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	_, _ = l.out.Write(append(b, '\n'))
}
