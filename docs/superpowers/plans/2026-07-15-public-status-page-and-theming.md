# 公开展示页与主题系统 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: 用 superpowers:subagent-driven-development(推荐)或 superpowers:executing-plans 按任务逐个实现。步骤用 `- [ ]` 复选框跟踪。
>
> **⚠ 本仓库不是 git 仓库**(见项目记忆)。所有 "Checkpoint" 步骤 = 运行验证命令确认绿灯,**不执行 git commit**。Go 用 `C:/Users/Admin/go-sdk/go/bin/go.exe`,前端在 `web/` 下用 npm。

**Goal:** 增加公网无鉴权只读展示页(脱敏节点卡片 + TCP 延迟曲线)与站点级主题自定义(背景图/视频 URL、预设主题色、面板质感),同时把管理后台迁到 `/admin/*`,并且不破坏 agent"只出站/无监听/无特权"的安全边界。

**Architecture:** 后端新增独立 `publicapi` 包 + 白名单投影(敏感字段物理隔绝),4 张新表(node_profile / probe_target / probe_sample / site_settings);探测目标经现有 config_hint 通道下发,agent 用无特权 TCP 拨测,结果随 MetricBatch 可选字段回传;前端拆成公开区(根路径 `/`,无鉴权数据层)与管理区(`/admin/*`),主题两层叠加(站点 CSS 变量 + 个人 light/dark)。

**Tech Stack:** Go 1.24(stdlib + modernc.org/sqlite + coder/websocket)、React + Vite + TanStack Query + uPlot + react-router-dom、Vitest、Playwright。

**规范文档:** `docs/superpowers/specs/2026-07-15-public-status-page-and-theming-design.md`

---

## 文件结构总览

**后端(Go)**
- `internal/server/store/migrations/0005_public_display.sql` — 新建:4 张表
- `internal/server/store/publicdisplay.go` — 新建:node_profile / probe_target / site_settings 的 store CRUD + public_id 派生
- `internal/server/store/probesamples.go` — 新建:probe_sample 写入/查询 + retention 删除
- `internal/server/store/retention.go` — 修改:清理也删 probe_sample
- `internal/protocol/agent.go` — 修改:MetricBatch 增加可选 `Probes []ProbeResult`
- `internal/server/stream/agent.go` — 修改:ConfigHint 增加 `ProbeTargets`;新增按 agent 推送更新
- `internal/server/ingest/ingest.go` — 修改:解析并入库 probes(校验归属)
- `internal/server/publicapi/` — 新建包:handler.go(路由)、projection.go(白名单投影)、service.go、ratelimit 装配、cache.go
- `internal/server/adminapi/` — 新增:profile.go、probetargets.go、sitesettings.go + handler 注册
- `cmd/server/main.go` — 修改:装配 publicapi、site-settings、config_hint 动态化
- `internal/config/config.go` — 修改:`DefaultSampleInterval` 15s→10s
- `internal/agent/probe/probe.go` — 新建:TCP 拨测器
- `internal/agent/transport/wss.go` + `internal/agent/transport/https.go` — 修改:读取 config_hint 的 probe_targets 并回调
- `cmd/agent/run.go` — 修改:接线 probe 采集进 MetricBatch

**前端(web/src)**
- `web/src/api/publicClient.ts` — 新建:无凭证 GET
- `web/src/api/publicTypes.ts` — 新建:公开投影类型
- `web/src/theme/siteTheme.tsx` — 新建:站点主题 provider(拉 /public/v1/theme,写 CSS 变量)
- `web/src/components/AppBackground.tsx` — 新建:背景图/视频层
- `web/src/components/NodeCard.tsx` — 新建:三形态卡片
- `web/src/components/CardStyleToggle.tsx` — 新建:形态切换
- `web/src/pages/public/PublicOverviewPage.tsx` — 新建:统计条 + 卡片网格
- `web/src/pages/public/PublicNodeDetailPage.tsx` — 新建:详情 + 延迟曲线
- `web/src/pages/public/PublicLayout.tsx` — 新建:公开区外壳
- `web/src/App.tsx` — 修改:路由拆分(公开 `/`、管理 `/admin/*`)
- `web/src/pages/AgentDetailPage.tsx` — 修改:加"公开展示配置"编辑区
- `web/src/pages/SettingsPage.tsx` — 修改:外观 + 公开页分区
- `web/src/styles/tokens.css` + `app.css` — 修改:主题 CSS 变量、面板质感、掉线态
- `web/e2e/*.spec.ts` + `web/e2e/global-setup.ts` — 修改/新增:路径迁移 + 公开区用例

**文档**
- `docs/security.md`、`docs/protocol.md`、`docs/configuration.md`、`docs/testing.md` — 修改

---

## 阶段 A — 数据层(store + 迁移)

### Task A1: 迁移文件与表结构

**Files:**
- Create: `internal/server/store/migrations/0005_public_display.sql`
- Test: `internal/server/store/publicdisplay_test.go`

- [ ] **Step 1: 写迁移 SQL**

`internal/server/store/migrations/0005_public_display.sql`:
```sql
-- 公开展示页与探测目标。node_profile/probe_target 的 address 等敏感字段
-- 绝不进入公开投影;site_settings 单行保存站点主题与公开页开关。

CREATE TABLE node_profile (
    agent_id            TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
    public_id           TEXT NOT NULL UNIQUE,
    alias               TEXT NOT NULL DEFAULT '',
    region_code         TEXT NOT NULL DEFAULT '',
    public_enabled      INTEGER NOT NULL DEFAULT 1 CHECK (public_enabled IN (0,1)),
    traffic_limit_bytes INTEGER NOT NULL DEFAULT 0 CHECK (traffic_limit_bytes >= 0),
    traffic_meter       TEXT NOT NULL DEFAULT 'total' CHECK (traffic_meter IN ('rx','tx','total')),
    sort_weight         INTEGER NOT NULL DEFAULT 0,
    updated_at          TEXT NOT NULL
);

CREATE TABLE probe_target (
    id         TEXT PRIMARY KEY,
    agent_id   TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    label      TEXT NOT NULL DEFAULT '',
    address    TEXT NOT NULL,
    enabled    INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
    created_at TEXT NOT NULL
);
CREATE INDEX idx_probe_target_agent ON probe_target(agent_id);

CREATE TABLE probe_sample (
    agent_id  TEXT NOT NULL,
    target_id TEXT NOT NULL REFERENCES probe_target(id) ON DELETE CASCADE,
    ts        TEXT NOT NULL,
    rtt_ms    REAL
);
CREATE INDEX idx_probe_sample_agent_ts ON probe_sample(agent_id, ts);
CREATE INDEX idx_probe_sample_target_ts ON probe_sample(target_id, ts);

CREATE TABLE site_settings (
    id                  INTEGER PRIMARY KEY CHECK (id = 1),
    public_page_enabled INTEGER NOT NULL DEFAULT 0 CHECK (public_page_enabled IN (0,1)),
    public_id_secret    BLOB NOT NULL,
    theme_color         TEXT NOT NULL DEFAULT 'blue',
    panel_style         TEXT NOT NULL DEFAULT 'frosted' CHECK (panel_style IN ('solid','frosted','transparent')),
    bg_type             TEXT NOT NULL DEFAULT 'none' CHECK (bg_type IN ('none','image','video')),
    bg_url              TEXT NOT NULL DEFAULT '',
    default_card_style  TEXT NOT NULL DEFAULT 'ring' CHECK (default_card_style IN ('ring','compact','bars')),
    updated_at          TEXT NOT NULL
);
```

- [ ] **Step 2: 写迁移生效测试**

`internal/server/store/publicdisplay_test.go`:
```go
package store

import "testing"

func TestMigration0005CreatesTables(t *testing.T) {
	s := newTestStore(t) // 复用现有测试助手（见 store_test.go 中已有的建库助手）
	for _, table := range []string{"node_profile", "probe_target", "probe_sample", "site_settings"} {
		var name string
		err := s.db.QueryRow(
			`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, table,
		).Scan(&name)
		if err != nil || name != table {
			t.Fatalf("table %s missing: %v", table, err)
		}
	}
}
```
> 注:确认 `store_test.go` 里现有的建库助手名(如 `newTestStore` / `openTestStore`),用同一个。若名字不同,替换上面调用。

- [ ] **Step 3: 运行,预期通过(迁移自动应用)**

Run: `C:/Users/Admin/go-sdk/go/bin/go.exe test ./internal/server/store/ -run TestMigration0005 -v`
Expected: PASS

- [ ] **Step 4: Checkpoint** — `C:/Users/Admin/go-sdk/go/bin/go.exe vet ./internal/server/store/` 无错。

### Task A2: public_id 派生 + site_settings 读写

**Files:**
- Create: `internal/server/store/publicdisplay.go`
- Test: `internal/server/store/publicdisplay_test.go`(追加)

- [ ] **Step 1: 写 public_id 与 site_settings 测试**

追加到 `publicdisplay_test.go`:
```go
func TestSiteSettingsDefaultsAndSecretStable(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	ss1, err := s.GetSiteSettings(ctx)
	if err != nil { t.Fatal(err) }
	if ss1.PublicPageEnabled { t.Fatal("public page must default disabled") }
	if len(ss1.PublicIDSecret) != 32 { t.Fatalf("secret len=%d", len(ss1.PublicIDSecret)) }
	ss2, _ := s.GetSiteSettings(ctx)
	if string(ss1.PublicIDSecret) != string(ss2.PublicIDSecret) {
		t.Fatal("public_id_secret must be stable across reads")
	}
}

func TestPublicIDDeterministic(t *testing.T) {
	secret := []byte("0123456789abcdef0123456789abcdef")
	a := DerivePublicID(secret, "agent-xyz")
	b := DerivePublicID(secret, "agent-xyz")
	if a != b || a == "" { t.Fatalf("non-deterministic public_id: %q %q", a, b) }
	if a == "agent-xyz" { t.Fatal("public_id must not equal agent_id") }
	if len(a) < 12 { t.Fatalf("public_id too short: %q", a) }
}
```
需要 import `context`。

- [ ] **Step 2: 运行,预期失败(未定义)**

Run: `C:/Users/Admin/go-sdk/go/bin/go.exe test ./internal/server/store/ -run 'TestSiteSettings|TestPublicID' -v`
Expected: FAIL(`GetSiteSettings`/`DerivePublicID` undefined)

- [ ] **Step 3: 实现**

`internal/server/store/publicdisplay.go`:
```go
package store

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"strings"
	"time"
)

// SiteSettings is the single-row station configuration.
type SiteSettings struct {
	PublicPageEnabled bool
	PublicIDSecret    []byte
	ThemeColor        string
	PanelStyle        string
	BGType            string
	BGURL             string
	DefaultCardStyle  string
}

// DerivePublicID returns a stable, non-reversible public identifier for an agent.
func DerivePublicID(secret []byte, agentID string) string {
	m := hmac.New(sha256.New, secret)
	m.Write([]byte(agentID))
	sum := m.Sum(nil)
	enc := base32.StdEncoding.WithPadding(base32.NoPadding)
	return strings.ToLower(enc.EncodeToString(sum))[:12]
}

// GetSiteSettings loads row id=1, lazily creating it with a random secret.
func (s *Store) GetSiteSettings(ctx context.Context) (SiteSettings, error) {
	var ss SiteSettings
	var enabled, _pad int
	err := s.db.QueryRowContext(ctx, `
SELECT public_page_enabled, public_id_secret, theme_color, panel_style, bg_type, bg_url, default_card_style
FROM site_settings WHERE id=1`).Scan(
		&enabled, &ss.PublicIDSecret, &ss.ThemeColor, &ss.PanelStyle, &ss.BGType, &ss.BGURL, &ss.DefaultCardStyle,
	)
	if err == nil {
		ss.PublicPageEnabled = enabled == 1
		return ss, nil
	}
	// Lazy create.
	secret := make([]byte, 32)
	if _, e := rand.Read(secret); e != nil { return SiteSettings{}, e }
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, e := s.db.ExecContext(ctx, `
INSERT INTO site_settings(id, public_page_enabled, public_id_secret, updated_at)
VALUES (1, 0, ?, ?)
ON CONFLICT(id) DO NOTHING`, secret, now)
	if e != nil { return SiteSettings{}, e }
	_ = _pad
	return s.GetSiteSettings(ctx)
}

// UpdateSiteSettings persists mutable theme/public fields (secret is immutable).
func (s *Store) UpdateSiteSettings(ctx context.Context, ss SiteSettings) error {
	enabled := 0
	if ss.PublicPageEnabled { enabled = 1 }
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := s.db.ExecContext(ctx, `
UPDATE site_settings SET public_page_enabled=?, theme_color=?, panel_style=?, bg_type=?, bg_url=?, default_card_style=?, updated_at=?
WHERE id=1`, enabled, ss.ThemeColor, ss.PanelStyle, ss.BGType, ss.BGURL, ss.DefaultCardStyle, now)
	return err
}
```
> 确认 `Store` 结构体字段名是 `db`(见 store.go)。若不同请对齐。

- [ ] **Step 4: 运行,预期通过**

Run: `C:/Users/Admin/go-sdk/go/bin/go.exe test ./internal/server/store/ -run 'TestSiteSettings|TestPublicID' -v`
Expected: PASS

- [ ] **Step 5: Checkpoint** — `go vet ./internal/server/store/`。

### Task A3: node_profile CRUD(含懒创建 + public_id)

**Files:**
- Modify: `internal/server/store/publicdisplay.go`
- Test: `internal/server/store/publicdisplay_test.go`(追加)

- [ ] **Step 1: 测试**
```go
func TestNodeProfileUpsertAndLookupByPublicID(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	seedAgent(t, s, "agent-1", "realhost") // 复用现有 seed 助手，插入 agents 行
	ss, _ := s.GetSiteSettings(ctx)
	pid := DerivePublicID(ss.PublicIDSecret, "agent-1")

	if err := s.EnsureNodeProfile(ctx, "agent-1", pid); err != nil { t.Fatal(err) }
	in := NodeProfile{AgentID: "agent-1", Alias: "美国1", RegionCode: "US",
		PublicEnabled: true, TrafficLimitBytes: 1 << 40, TrafficMeter: "total"}
	if err := s.UpdateNodeProfile(ctx, in); err != nil { t.Fatal(err) }

	got, err := s.GetNodeProfileByPublicID(ctx, pid)
	if err != nil { t.Fatal(err) }
	if got.AgentID != "agent-1" || got.Alias != "美国1" || got.RegionCode != "US" {
		t.Fatalf("bad profile: %+v", got)
	}
}
```
> 确认现有插入 agents 行的测试助手名(如 `seedAgent`/`insertAgent`),对齐调用。

- [ ] **Step 2: 运行,预期失败**

Run: `C:/Users/Admin/go-sdk/go/bin/go.exe test ./internal/server/store/ -run TestNodeProfile -v` → FAIL

- [ ] **Step 3: 实现(追加到 publicdisplay.go)**
```go
type NodeProfile struct {
	AgentID           string
	PublicID          string
	Alias             string
	RegionCode        string
	PublicEnabled     bool
	TrafficLimitBytes int64
	TrafficMeter      string
	SortWeight        int
}

// EnsureNodeProfile creates a default profile row if absent (idempotent).
func (s *Store) EnsureNodeProfile(ctx context.Context, agentID, publicID string) error {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := s.db.ExecContext(ctx, `
INSERT INTO node_profile(agent_id, public_id, updated_at) VALUES (?,?,?)
ON CONFLICT(agent_id) DO NOTHING`, agentID, publicID, now)
	return err
}

func (s *Store) UpdateNodeProfile(ctx context.Context, p NodeProfile) error {
	enabled := 0
	if p.PublicEnabled { enabled = 1 }
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := s.db.ExecContext(ctx, `
UPDATE node_profile SET alias=?, region_code=?, public_enabled=?, traffic_limit_bytes=?, traffic_meter=?, sort_weight=?, updated_at=?
WHERE agent_id=?`, p.Alias, p.RegionCode, enabled, p.TrafficLimitBytes, p.TrafficMeter, p.SortWeight, now, p.AgentID)
	return err
}

func (s *Store) GetNodeProfile(ctx context.Context, agentID string) (NodeProfile, error) {
	return s.scanProfile(s.db.QueryRowContext(ctx, profileSelect+` WHERE agent_id=?`, agentID))
}

func (s *Store) GetNodeProfileByPublicID(ctx context.Context, publicID string) (NodeProfile, error) {
	return s.scanProfile(s.db.QueryRowContext(ctx, profileSelect+` WHERE public_id=?`, publicID))
}

const profileSelect = `SELECT agent_id, public_id, alias, region_code, public_enabled, traffic_limit_bytes, traffic_meter, sort_weight FROM node_profile`

func (s *Store) scanProfile(row interface{ Scan(...any) error }) (NodeProfile, error) {
	var p NodeProfile
	var enabled int
	if err := row.Scan(&p.AgentID, &p.PublicID, &p.Alias, &p.RegionCode, &enabled, &p.TrafficLimitBytes, &p.TrafficMeter, &p.SortWeight); err != nil {
		if err == sql.ErrNoRows { return NodeProfile{}, ErrNotFound }
		return NodeProfile{}, err
	}
	p.PublicEnabled = enabled == 1
	return p, nil
}
```
需要 import `database/sql`。确认 `ErrNotFound` 已存在(store 包内已用)。

- [ ] **Step 4: 运行,预期通过** → `go test ./internal/server/store/ -run TestNodeProfile -v` PASS
- [ ] **Step 5: Checkpoint** — `go vet ./internal/server/store/`。

### Task A4: probe_target CRUD(≤5 上限在服务层校验,store 提供计数)

**Files:**
- Modify: `internal/server/store/publicdisplay.go`
- Test: 追加

- [ ] **Step 1: 测试**
```go
func TestProbeTargetCRUDAndCount(t *testing.T) {
	s := newTestStore(t); ctx := context.Background()
	seedAgent(t, s, "agent-1", "h")
	id, err := s.CreateProbeTarget(ctx, "agent-1", "香港", "1.2.3.4:443")
	if err != nil { t.Fatal(err) }
	n, _ := s.CountProbeTargets(ctx, "agent-1")
	if n != 1 { t.Fatalf("count=%d", n) }
	list, _ := s.ListProbeTargets(ctx, "agent-1")
	if len(list) != 1 || list[0].Address != "1.2.3.4:443" || list[0].ID != id {
		t.Fatalf("bad list: %+v", list)
	}
	if err := s.DeleteProbeTarget(ctx, "agent-1", id); err != nil { t.Fatal(err) }
	n, _ = s.CountProbeTargets(ctx, "agent-1")
	if n != 0 { t.Fatalf("count after delete=%d", n) }
}
```

- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现**
```go
type ProbeTarget struct {
	ID       string
	AgentID  string
	Label    string
	Address  string
	Enabled  bool
}

func (s *Store) CreateProbeTarget(ctx context.Context, agentID, label, address string) (string, error) {
	id := newUUID() // 复用现有 uuid 生成方式（store 或 google/uuid）
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := s.db.ExecContext(ctx, `
INSERT INTO probe_target(id, agent_id, label, address, enabled, created_at) VALUES (?,?,?,?,1,?)`,
		id, agentID, label, address, now)
	return id, err
}

func (s *Store) CountProbeTargets(ctx context.Context, agentID string) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM probe_target WHERE agent_id=?`, agentID).Scan(&n)
	return n, err
}

func (s *Store) ListProbeTargets(ctx context.Context, agentID string) ([]ProbeTarget, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, agent_id, label, address, enabled FROM probe_target WHERE agent_id=? ORDER BY created_at`, agentID)
	if err != nil { return nil, err }
	defer rows.Close()
	var out []ProbeTarget
	for rows.Next() {
		var t ProbeTarget; var en int
		if err := rows.Scan(&t.ID, &t.AgentID, &t.Label, &t.Address, &en); err != nil { return nil, err }
		t.Enabled = en == 1
		out = append(out, t)
	}
	return out, rows.Err()
}

// ListEnabledProbeTargetsForAgent is used by config_hint dispatch (id+address only).
func (s *Store) ListEnabledProbeTargets(ctx context.Context, agentID string) ([]ProbeTarget, error) {
	all, err := s.ListProbeTargets(ctx, agentID)
	if err != nil { return nil, err }
	var out []ProbeTarget
	for _, t := range all { if t.Enabled { out = append(out, t) } }
	return out, nil
}

func (s *Store) DeleteProbeTarget(ctx context.Context, agentID, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM probe_target WHERE id=? AND agent_id=?`, id, agentID)
	if err != nil { return err }
	if n, _ := res.RowsAffected(); n == 0 { return ErrNotFound }
	return nil
}

// ProbeTargetBelongsTo reports whether target_id is owned by agentID (ingest guard).
func (s *Store) ProbeTargetBelongsTo(ctx context.Context, agentID, targetID string) (bool, error) {
	var one int
	err := s.db.QueryRowContext(ctx, `SELECT 1 FROM probe_target WHERE id=? AND agent_id=?`, targetID, agentID).Scan(&one)
	if err == sql.ErrNoRows { return false, nil }
	return err == nil, err
}
```
> `newUUID()`:若 store 包无此助手,直接用 `github.com/google/uuid`.`NewString()`(adminapi 已用)。

- [ ] **Step 4: 运行 → PASS**
- [ ] **Step 5: Checkpoint**

### Task A5: probe_sample 写入/查询 + 纳入 retention

**Files:**
- Create: `internal/server/store/probesamples.go`
- Modify: `internal/server/store/retention.go`(DeleteMetricSamplesOlderThan 附带删 probe_sample)
- Test: `internal/server/store/probesamples_test.go`

- [ ] **Step 1: 测试**
```go
package store

import ("context"; "testing"; "time")

func TestProbeSampleInsertAndRangeQuery(t *testing.T) {
	s := newTestStore(t); ctx := context.Background()
	seedAgent(t, s, "a", "h")
	tid, _ := s.CreateProbeTarget(ctx, "a", "hk", "1.2.3.4:443")
	base := time.Date(2026,7,15,0,0,0,0,time.UTC)
	rtt := 42.5
	if err := s.InsertProbeSamples(ctx, "a", base, []ProbeSampleIn{{TargetID: tid, RTTMillis: &rtt}}); err != nil { t.Fatal(err) }
	series, err := s.QueryProbeSeries(ctx, "a", base.Add(-time.Hour), base.Add(time.Hour))
	if err != nil { t.Fatal(err) }
	if len(series) != 1 || series[0].TargetID != tid || len(series[0].Points) != 1 {
		t.Fatalf("bad series: %+v", series)
	}
	if series[0].Points[0].RTTMillis == nil || *series[0].Points[0].RTTMillis != 42.5 {
		t.Fatalf("bad rtt")
	}
}

func TestProbeSampleRetentionDelete(t *testing.T) {
	s := newTestStore(t); ctx := context.Background()
	seedAgent(t, s, "a", "h")
	tid, _ := s.CreateProbeTarget(ctx, "a", "hk", "1.2.3.4:443")
	old := time.Now().UTC().Add(-8*24*time.Hour)
	rtt := 1.0
	_ = s.InsertProbeSamples(ctx, "a", old, []ProbeSampleIn{{TargetID: tid, RTTMillis: &rtt}})
	cutoff := time.Now().UTC().Add(-7*24*time.Hour)
	if _, err := s.DeleteProbeSamplesOlderThan(ctx, cutoff, 1000); err != nil { t.Fatal(err) }
	series, _ := s.QueryProbeSeries(ctx, "a", old.Add(-time.Hour), time.Now().UTC())
	total := 0; for _, sr := range series { total += len(sr.Points) }
	if total != 0 { t.Fatalf("expected purge, got %d points", total) }
}
```

- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现 probesamples.go**
```go
package store

import ("context"; "time")

type ProbeSampleIn struct {
	TargetID  string
	RTTMillis *float64 // nil = connect failed
}

type ProbePoint struct {
	TS        time.Time
	RTTMillis *float64
}

type ProbeSeries struct {
	TargetID string
	Label    string
	Points   []ProbePoint
}

func (s *Store) InsertProbeSamples(ctx context.Context, agentID string, ts time.Time, samples []ProbeSampleIn) error {
	if len(samples) == 0 { return nil }
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil { return err }
	tss := ts.UTC().Format(time.RFC3339Nano)
	for _, sm := range samples {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO probe_sample(agent_id, target_id, ts, rtt_ms) VALUES (?,?,?,?)`,
			agentID, sm.TargetID, tss, sm.RTTMillis); err != nil {
			_ = tx.Rollback(); return err
		}
	}
	return tx.Commit()
}

func (s *Store) QueryProbeSeries(ctx context.Context, agentID string, from, to time.Time) ([]ProbeSeries, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT ps.target_id, COALESCE(pt.label,''), ps.ts, ps.rtt_ms
FROM probe_sample ps LEFT JOIN probe_target pt ON pt.id = ps.target_id
WHERE ps.agent_id=? AND ps.ts >= ? AND ps.ts <= ?
ORDER BY ps.target_id, ps.ts`,
		agentID, from.UTC().Format(time.RFC3339Nano), to.UTC().Format(time.RFC3339Nano))
	if err != nil { return nil, err }
	defer rows.Close()
	byTarget := map[string]*ProbeSeries{}
	var order []string
	for rows.Next() {
		var tid, label, tsStr string
		var rtt *float64
		if err := rows.Scan(&tid, &label, &tsStr, &rtt); err != nil { return nil, err }
		ts, _ := time.Parse(time.RFC3339Nano, tsStr)
		sr, ok := byTarget[tid]
		if !ok { sr = &ProbeSeries{TargetID: tid, Label: label}; byTarget[tid] = sr; order = append(order, tid) }
		sr.Points = append(sr.Points, ProbePoint{TS: ts, RTTMillis: rtt})
	}
	out := make([]ProbeSeries, 0, len(order))
	for _, tid := range order { out = append(out, *byTarget[tid]) }
	return out, rows.Err()
}

func (s *Store) DeleteProbeSamplesOlderThan(ctx context.Context, cutoff time.Time, limit int) (int, error) {
	res, err := s.db.ExecContext(ctx,
		`DELETE FROM probe_sample WHERE rowid IN (SELECT rowid FROM probe_sample WHERE ts < ? LIMIT ?)`,
		cutoff.UTC().Format(time.RFC3339Nano), limit)
	if err != nil { return 0, err }
	n, _ := res.RowsAffected()
	return int(n), nil
}
```

- [ ] **Step 4: retention 纳管** — 修改 `internal/server/retention/retention.go` 的 `RunOnce`,在 metric 删除循环后补一段(同 cutoff/batch):
```go
	// Purge probe samples on the same retention window.
	for {
		if ctx.Err() != nil { return total, ctx.Err() }
		n, err := c.Store.DeleteProbeSamplesOlderThan(ctx, cutoff, c.batchSize())
		if err != nil { return total, err }
		total += n
		if n < c.batchSize() { break }
	}
```

- [ ] **Step 5: 运行 → PASS**

Run: `C:/Users/Admin/go-sdk/go/bin/go.exe test ./internal/server/store/ ./internal/server/retention/ -v`
Expected: PASS

- [ ] **Step 6: Checkpoint** — `go vet ./internal/server/store/ ./internal/server/retention/`。

---

## 阶段 B — 协议与探测入库

### Task B1: MetricBatch 增加可选 Probes 字段 + 校验

**Files:**
- Modify: `internal/protocol/agent.go`
- Test: `internal/protocol/agent_test.go`(追加)

- [ ] **Step 1: 测试**
```go
func TestValidateMetricBatchProbesOptional(t *testing.T) {
	b := validBatch() // 复用现有构造合法 batch 的助手
	if err := ValidateMetricBatch(&b); err != nil { t.Fatalf("no probes should pass: %v", err) }
	rtt := 12.3
	b.Probes = []ProbeResult{{TargetID: "t1", RTTMillis: &rtt}}
	if err := ValidateMetricBatch(&b); err != nil { t.Fatalf("valid probes: %v", err) }
	b.Probes = make([]ProbeResult, MaxProbeResults+1)
	if err := ValidateMetricBatch(&b); err == nil { t.Fatal("over-limit probes must fail") }
	b.Probes = []ProbeResult{{TargetID: ""}}
	if err := ValidateMetricBatch(&b); err == nil { t.Fatal("empty target_id must fail") }
	neg := -1.0
	b.Probes = []ProbeResult{{TargetID: "t1", RTTMillis: &neg}}
	if err := ValidateMetricBatch(&b); err == nil { t.Fatal("negative rtt must fail") }
}
```
> 确认现有构造合法 batch 的助手名;若无,内联构造(参考 agent_test.go 现有用例)。

- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — 在 `agent.go` 增加类型与常量,并在 `MetricBatch` 加字段、`ValidateMetricBatch` 末尾(`Traffic` 校验后)加校验:
```go
// MaxProbeResults bounds probe results per batch.
const MaxProbeResults = 5

// ProbeResult is one TCP probe outcome. RTTMillis nil means connect failed.
type ProbeResult struct {
	TargetID  string   `json:"target_id"`
	RTTMillis *float64 `json:"rtt_ms,omitempty"`
}
```
`MetricBatch` 增加字段(放 Traffic 后):
```go
	Probes          []ProbeResult `json:"probes,omitempty"`
```
`ValidateMetricBatch` 内 `if b.Traffic != nil {...}` 之后:
```go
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
			if err := requireFiniteNonNeg(prefix+".rtt_ms", *p.RTTMillis); err != nil { return err }
		}
	}
```

- [ ] **Step 4: 运行 → PASS**
- [ ] **Step 5: Checkpoint** — `go test ./internal/protocol/ -v` 全绿。

### Task B2: ingest 解析并入库 probes(校验归属)

**Files:**
- Modify: `internal/server/ingest/ingest.go`
- Test: `internal/server/ingest/ingest_test.go`(追加)

- [ ] **Step 1: 测试** — 断言:携带合法 probe(target 属于该 agent)的 batch 入库后能查到 probe_sample;target 不属于该 agent 时被静默丢弃(不使整个 ingest 失败)。
```go
func TestIngestStoresBelongingProbesOnly(t *testing.T) {
	// 复用现有 ingest 测试脚手架建 Store+Service+active agent "a"
	// 建两个 target：t_own(属于 a)、t_other(属于 b)
	// 上报 batch.Probes = [{t_own, 10ms}, {t_other, 20ms}]
	// 断言 QueryProbeSeries(a) 只含 t_own 一条
}
```
> 按 ingest_test.go 现有风格补全(建 agent、调用 svc.Ingest)。

- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — 在 `Service.Ingest` 成功 `IngestMetricsTx` 之后、`AfterIngest` 之前,加:
```go
	if inserted && len(batch.Probes) > 0 {
		samples := make([]store.ProbeSampleIn, 0, len(batch.Probes))
		for _, p := range batch.Probes {
			ok, err := s.Store.ProbeTargetBelongsTo(ctx, authAgentID, p.TargetID)
			if err != nil || !ok {
				continue // 忽略伪造/陈旧 target，不失败整批
			}
			samples = append(samples, store.ProbeSampleIn{TargetID: p.TargetID, RTTMillis: p.RTTMillis})
		}
		if len(samples) > 0 {
			if err := s.Store.InsertProbeSamples(ctx, authAgentID, batch.Timestamp.UTC(), samples); err != nil {
				// 探测入库失败不得影响指标接收成功；仅记录（此处无 logger，忽略）。
				_ = err
			}
		}
	}
```

- [ ] **Step 4: 运行 → PASS**;并跑 `go test ./internal/server/ingest/ -v`
- [ ] **Step 5: Checkpoint**

---

## 阶段 C — config_hint 下发探测目标

### Task C1: ConfigHint 增加 ProbeTargets + 校验

**Files:**
- Modify: `internal/server/stream/agent.go`
- Test: `internal/server/stream/agent_test.go`(追加)

- [ ] **Step 1: 测试** — 断言:含 probe_targets 的 ConfigHint 通过 `validateConfigHint`;address 为空的 target 被拒。
```go
func TestValidateConfigHintProbeTargets(t *testing.T) {
	h := ConfigHint{Type: ConfigHintType, SampleIntervalSeconds: 10, Revision: 2,
		ProbeTargets: []ProbeTargetHint{{ID: "t1", Address: "1.2.3.4:443"}}}
	if err := validateConfigHint(h); err != nil { t.Fatalf("valid: %v", err) }
	h.ProbeTargets = []ProbeTargetHint{{ID: "t1", Address: ""}}
	if err := validateConfigHint(h); err == nil { t.Fatal("empty address must fail") }
}
```

- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — 修改 `ConfigHint` 结构与 `validateConfigHint`:
```go
type ProbeTargetHint struct {
	ID      string `json:"id"`
	Address string `json:"address"`
}

type ConfigHint struct {
	Type                  string            `json:"type"`
	SampleIntervalSeconds int               `json:"sample_interval_seconds"`
	Revision              int64             `json:"revision"`
	ProbeTargets          []ProbeTargetHint `json:"probe_targets,omitempty"`
}
```
`validateConfigHint` 末尾追加:
```go
	if len(hint.ProbeTargets) > 5 {
		return errors.New("stream: probe_targets must be <= 5")
	}
	for _, pt := range hint.ProbeTargets {
		if strings.TrimSpace(pt.ID) == "" || strings.TrimSpace(pt.Address) == "" {
			return errors.New("stream: probe target id/address required")
		}
	}
```
需要 import `strings`(stream 包已 import)。

- [ ] **Step 4: 运行 → PASS**
- [ ] **Step 5: Checkpoint**

### Task C2: 服务端按 agent 组装 config_hint + 变更推送

**Files:**
- Modify: `internal/server/stream/agent.go`(新增 `HintProvider` 回调 + `PushConfigHint(agentID)`)
- Modify: `cmd/server/main.go`(装配:hint 来自 store.ListEnabledProbeTargets;admin 改探测目标后调用 PushConfigHint)
- Test: `internal/server/stream/agent_test.go`(追加,针对 hint 组装函数)

- [ ] **Step 1: 测试** — 针对一个纯函数 `buildConfigHint(sampleSecs int, rev int64, targets []ProbeTargetHint) ConfigHint`,断言字段映射正确、Type 固定。(推送到活跃连接的行为已有连接管理,归 E2E 覆盖。)
```go
func TestBuildConfigHint(t *testing.T) {
	h := buildConfigHint(10, 5, []ProbeTargetHint{{ID:"t1",Address:"a:1"}})
	if h.Type != ConfigHintType || h.SampleIntervalSeconds != 10 || h.Revision != 5 || len(h.ProbeTargets) != 1 {
		t.Fatalf("bad hint: %+v", h)
	}
}
```

- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — stream/agent.go 增加:
```go
func buildConfigHint(sampleSecs int, rev int64, targets []ProbeTargetHint) ConfigHint {
	return ConfigHint{Type: ConfigHintType, SampleIntervalSeconds: sampleSecs, Revision: rev, ProbeTargets: targets}
}

// HintProvider returns the current config hint for an agent (probe targets + interval).
// Set by the server so per-agent hints reflect live probe_target rows.
type HintProvider func(agentID string) ConfigHint

// PushConfigHint sends an updated hint to an agent's active WSS connection, if any.
func (h *Handler) PushConfigHint(ctx context.Context, agentID string) {
	if h.Provider == nil { return }
	hint := h.Provider(agentID)
	h.mu.Lock()
	var target *websocket.Conn
	for conn, id := range h.conns {
		if id == agentID { target = conn; break }
	}
	h.mu.Unlock()
	if target != nil {
		_ = WriteConfigHint(ctx, target, hint)
	}
}
```
在 `Handler` 结构加字段 `Provider HintProvider`。在 `Stream` 里发送初始 hint 处,若 `h.Provider != nil` 则用 `h.Provider(agentID)` 覆盖 `h.ConfigHint`。
- HTTPS 轮询侧:`ingest.Handler.Metrics` 成功响应体改为携带 hint(见 Task C3)。

- [ ] **Step 4: main.go 装配** — 用闭包提供 hint:
```go
streamHandler.Provider = func(agentID string) stream.ConfigHint {
	targets, _ := s.ListEnabledProbeTargets(context.Background(), agentID)
	hints := make([]stream.ProbeTargetHint, 0, len(targets))
	for _, t := range targets { hints = append(hints, stream.ProbeTargetHint{ID: t.ID, Address: t.Address}) }
	return stream.ConfigHint{Type: stream.ConfigHintType, SampleIntervalSeconds: 10, Revision: time.Now().Unix(), ProbeTargets: hints}
}
```
admin 探测目标增删后调用 `streamHandler.PushConfigHint(r.Context(), agentID)`(在 Task D2 接线)。

- [ ] **Step 5: 运行 → PASS** + Checkpoint(`go build ./cmd/server`)。

### Task C3: HTTPS 轮询响应携带 config_hint

**Files:**
- Modify: `internal/server/ingest/ingest.go`(Handler 增加可选 HintProvider,响应体带 hint)
- Test: `internal/server/ingest/ingest_test.go`(追加)

- [ ] **Step 1: 测试** — 断言:配置了 HintProvider 时,202 响应体含 `config_hint` 对象(type/sample_interval_seconds/probe_targets);未配置时响应体仍为 `{"status":"accepted"}`。
- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — `Handler` 加字段 `Hint func(agentID string) any`;成功分支改为:
```go
	resp := map[string]any{"status": "accepted"}
	if h.Hint != nil {
		if hint := h.Hint(agentID); hint != nil { resp["config_hint"] = hint }
	}
	w.WriteHeader(http.StatusAccepted)
	_ = json.NewEncoder(w).Encode(resp)
```
main.go 装配 `ingestHandler.Hint = func(id string) any { return streamHandler.Provider(id) }`。
- [ ] **Step 4: 运行 → PASS** + Checkpoint

---

## 阶段 D — 管理接口(登录后)

### Task D1: node profile 管理接口

**Files:**
- Create: `internal/server/adminapi/profile.go`
- Modify: `internal/server/adminapi/handler.go`(注册 + Service 依赖已含 Store)
- Test: `internal/server/adminapi/profile_test.go`

- [ ] **Step 1: 测试** — GET 返回默认 profile;PUT 校验 region_code(2 字母或空)、traffic_meter 枚举、traffic_limit≥0;非法值 400;无 cookie 401(RequireAdmin 已覆盖,补一条断言)。
```go
func TestPutProfileValidation(t *testing.T) {
	// 复用 adminapi handler_test.go 的登录脚手架，拿到 cookie+csrf
	// PUT /api/v1/admin/agents/a/profile {"traffic_meter":"bad"} → 400 invalid_meter
	// PUT {"region_code":"USA"} → 400 invalid_region
	// PUT {"alias":"美国1","region_code":"US","traffic_meter":"total","traffic_limit_bytes":1099511627776,"public_enabled":true} → 200
}
```

- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现 profile.go** — handler:GET 调 `Service.Store.EnsureNodeProfile`(用 site secret 派生 public_id)+ `GetNodeProfile`;PUT decodeStrictJSON,校验后 `UpdateNodeProfile`。示例 PUT 校验:
```go
func (h *Handler) PutAgentProfile(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" || strings.Contains(id, "/") { writeErr(w, 400, "invalid_id", "invalid agent id"); return }
	var req struct {
		Alias string `json:"alias"`
		RegionCode string `json:"region_code"`
		PublicEnabled bool `json:"public_enabled"`
		TrafficLimitBytes int64 `json:"traffic_limit_bytes"`
		TrafficMeter string `json:"traffic_meter"`
		SortWeight int `json:"sort_weight"`
	}
	if err := decodeStrictJSON(w, r, &req); err != nil { return }
	if len(req.Alias) > 64 { writeErr(w, 400, "invalid_alias", "alias too long"); return }
	if req.RegionCode != "" && len(req.RegionCode) != 2 { writeErr(w, 400, "invalid_region", "region_code must be 2 letters or empty"); return }
	switch req.TrafficMeter { case "rx","tx","total": default: writeErr(w, 400, "invalid_meter", "bad traffic_meter"); return }
	if req.TrafficLimitBytes < 0 { writeErr(w, 400, "invalid_limit", "limit must be >= 0"); return }
	if err := h.Service.SaveAgentProfile(r.Context(), id, req.Alias, req.RegionCode, req.PublicEnabled, req.TrafficLimitBytes, req.TrafficMeter, req.SortWeight); err != nil {
		if errors.Is(err, store.ErrNotFound) { writeErr(w, 404, "not_found", "agent not found"); return }
		writeErr(w, 500, "internal_error", "save failed"); return
	}
	writeJSON(w, 200, map[string]any{"status":"saved"})
}
```
`Service.SaveAgentProfile`:先 `GetSiteSettings` 拿 secret → `DerivePublicID` → `EnsureNodeProfile` → `UpdateNodeProfile`。region_code 存储统一大写。
handler.go 注册:
```go
	mux.Handle("GET /api/v1/admin/agents/{id}/profile", wrap(h.GetAgentProfile))
	mux.Handle("PUT /api/v1/admin/agents/{id}/profile", wrap(h.PutAgentProfile))
```

- [ ] **Step 4: 运行 → PASS** + Checkpoint

### Task D2: probe target 管理接口(≤5)+ 变更推送

**Files:**
- Create: `internal/server/adminapi/probetargets.go`
- Modify: `internal/server/adminapi/handler.go`
- Test: `internal/server/adminapi/probetargets_test.go`

- [ ] **Step 1: 测试** — POST 第 6 个目标 → 400 too_many;address 非法(无端口/端口越界)→ 400;GET 列表;DELETE 生效;创建/删除后应触发 hint 推送(注入一个 `OnProbeChange func(agentID)` 断言被调用)。
- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — POST 校验:
```go
	host, portStr, err := net.SplitHostPort(req.Address)
	if err != nil || host == "" { writeErr(w, 400, "invalid_address", "must be host:port"); return }
	port, err := strconv.Atoi(portStr)
	if err != nil || port < 1 || port > 65535 { writeErr(w, 400, "invalid_address", "port must be 1-65535"); return }
	if len(req.Label) > 64 { writeErr(w, 400, "invalid_label", "label too long"); return }
	n, _ := h.Service.Store.CountProbeTargets(r.Context(), id)
	if n >= 5 { writeErr(w, 400, "too_many_targets", "max 5 probe targets"); return }
	tid, err := h.Service.Store.CreateProbeTarget(r.Context(), id, req.Label, req.Address)
	// ... on success: if h.OnProbeChange != nil { h.OnProbeChange(id) }
```
`Handler` 加字段 `OnProbeChange func(agentID string)`;main.go 设为 `func(id string){ streamHandler.PushConfigHint(context.Background(), id) }`。
注册:
```go
	mux.Handle("GET /api/v1/admin/agents/{id}/probe-targets", wrap(h.ListProbeTargets))
	mux.Handle("POST /api/v1/admin/agents/{id}/probe-targets", wrap(h.CreateProbeTarget))
	mux.Handle("DELETE /api/v1/admin/agents/{id}/probe-targets/{tid}", wrap(h.DeleteProbeTarget))
```
> 公开侧不暴露 address;此处是管理接口,返回 address 合理(管理员本就配置它)。

- [ ] **Step 4: 运行 → PASS** + Checkpoint

### Task D3: site-settings 管理接口

**Files:**
- Create: `internal/server/adminapi/sitesettings.go`
- Modify: `internal/server/adminapi/handler.go`
- Test: `internal/server/adminapi/sitesettings_test.go`

- [ ] **Step 1: 测试** — GET 返回默认(public_page_enabled=false, panel=frosted, bg=none);PUT 校验:bg_url 非空时必须 https;panel_style/bg_type/theme_color/default_card_style 枚举;bg_type=none 允许空 url。**secret 绝不出现在响应**。
- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — 校验片段:
```go
	switch req.PanelStyle { case "solid","frosted","transparent": default: writeErr(w,400,"invalid_panel","bad panel_style"); return }
	switch req.BGType { case "none","image","video": default: writeErr(w,400,"invalid_bg","bad bg_type"); return }
	switch req.DefaultCardStyle { case "ring","compact","bars": default: writeErr(w,400,"invalid_card","bad card style"); return }
	if !allowedThemeColor(req.ThemeColor) { writeErr(w,400,"invalid_color","unknown theme color"); return }
	if req.BGType != "none" {
		u, err := url.Parse(req.BGURL)
		if err != nil || u.Scheme != "https" || u.Host == "" { writeErr(w,400,"invalid_bg_url","bg_url must be https"); return }
	}
```
`allowedThemeColor` 白名单:blue/violet/green/amber/red/cyan/pink(与前端色板一致)。GET/PUT 响应结构**只含**:public_page_enabled, theme_color, panel_style, bg_type, bg_url, default_card_style(不含 secret)。注册 `GET/PUT /api/v1/admin/site-settings`。
- [ ] **Step 4: 运行 → PASS** + Checkpoint

---

## 阶段 E — 公开接口 + 白名单投影

### Task E1: 公开投影(白名单)单元测试先行

**Files:**
- Create: `internal/server/publicapi/projection.go`
- Test: `internal/server/publicapi/projection_test.go`

- [ ] **Step 1: 测试(安全命脉)** — 断言 `PublicNodeView` 序列化后**不含** hostname/ip/agent_id/address/credential 字样;别名空回退 `node-<hash6>` 而非真实 hostname。
```go
func TestPublicNodeViewOmitsSensitiveFields(t *testing.T) {
	in := ProjectionInput{
		AgentID: "agent-secret-id", PublicID: "pub123", Hostname: "prod-db-01.internal",
		Alias: "", RegionCode: "US", Online: true, Status: "online",
	}
	v := ProjectNode(in)
	blob, _ := json.Marshal(v)
	s := string(blob)
	for _, bad := range []string{"prod-db-01", "agent-secret-id", "internal", "hostname", "address", "credential"} {
		if strings.Contains(strings.ToLower(s), strings.ToLower(bad)) {
			t.Fatalf("public view leaked %q: %s", bad, s)
		}
	}
	if !strings.HasPrefix(v.Alias, "node-") { t.Fatalf("empty alias must fall back to node-*, got %q", v.Alias) }
}
```

- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现 projection.go**
```go
package publicapi

import "strings"

type ProjectionInput struct {
	AgentID, PublicID, Hostname, Alias, RegionCode, Status string
	Online bool
	CPU, Mem, Disk, RxBps, TxBps *float64
	TrafficUsed, TrafficLimit *int64
	TrafficMeter, LastSampleTS string
}

type PublicNodeView struct {
	PublicID string `json:"public_id"`
	Alias string `json:"alias"`
	Region string `json:"region"`
	Online bool `json:"online"`
	Status string `json:"status"`
	CPUPercent *float64 `json:"cpu_percent,omitempty"`
	MemPercent *float64 `json:"mem_percent,omitempty"`
	DiskPercent *float64 `json:"disk_percent,omitempty"`
	RxBps *float64 `json:"rx_bps,omitempty"`
	TxBps *float64 `json:"tx_bps,omitempty"`
	TrafficUsedBytes *int64 `json:"traffic_used_bytes,omitempty"`
	TrafficLimitBytes *int64 `json:"traffic_limit_bytes,omitempty"`
	TrafficMeter string `json:"traffic_meter,omitempty"`
	LastSampleTS string `json:"last_sample_ts,omitempty"`
}

func ProjectNode(in ProjectionInput) PublicNodeView {
	alias := strings.TrimSpace(in.Alias)
	if alias == "" {
		suffix := in.PublicID
		if len(suffix) > 6 { suffix = suffix[:6] }
		alias = "node-" + suffix // 绝不回退 hostname
	}
	return PublicNodeView{
		PublicID: in.PublicID, Alias: alias, Region: in.RegionCode,
		Online: in.Online, Status: in.Status,
		CPUPercent: in.CPU, MemPercent: in.Mem, DiskPercent: in.Disk,
		RxBps: in.RxBps, TxBps: in.TxBps,
		TrafficUsedBytes: in.TrafficUsed, TrafficLimitBytes: in.TrafficLimit,
		TrafficMeter: in.TrafficMeter, LastSampleTS: in.LastSampleTS,
	}
}
```

- [ ] **Step 4: 运行 → PASS** + Checkpoint

### Task E2: publicapi service — 组装节点列表/详情/延迟/摘要/主题

**Files:**
- Create: `internal/server/publicapi/service.go`
- Test: `internal/server/publicapi/service_test.go`

- [ ] **Step 1: 测试** — 用内存 Store 建 2 个 agent(1 个 public_enabled、1 个 disabled),断言 `ListNodes` 只返回 enabled 的;`Summary` 统计正确;`NodeDetailByPublicID` 找不到返回 ErrNotFound;`Latency` 返回按 target 分组且 label 空时填 "节点N"。
- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — Service 依赖 `*store.Store`:
  - `ListNodes`:`ListAgentsWithLatest` + 对每个 join node_profile(public_enabled=1),用 metricsparse 解析 latest 取 CPU/mem/maxdisk/rx/tx + traffic(按 meter 口径算 used),`store.IsOnline` 判在线,`ProjectNode` 投影。traffic used 计算:meter=rx→traffic.rx_bytes;tx→tx_bytes;total→rx+tx。
  - `Summary`:遍历 enabled 节点计 online/offline/attention(critical 或 attention 状态)/total。
  - `NodeDetailByPublicID`:`GetNodeProfileByPublicID`→拿 agent_id→组装详情(含时区来自 latest.Traffic.Timezone)。
  - `Latency(publicID, from, to)`:解析 public_id→agent_id→`QueryProbeSeries`→对 label 空的按序号填 "节点1/2..."→**只输出 label,不含 address**;范围强制 ≤24h(超出则 clamp 或 400,选 400 更明确)。
- [ ] **Step 4: 运行 → PASS** + Checkpoint

### Task E3: publicapi handler — 路由 + 限流 + 总开关 + 缓存

**Files:**
- Create: `internal/server/publicapi/handler.go`, `cache.go`
- Test: `internal/server/publicapi/handler_test.go`

- [ ] **Step 1: 测试** — 总开关 off:`/public/v1/nodes` → 404,`/public/v1/theme` → 200(仅视觉字段);开关 on:200;超过 60/min/IP → 429;响应含 `Cache-Control`。断言 handler 不需要任何 cookie。
- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — Handler 持有 Service + `ratelimit.NewFixedWindow(60, time.Minute)` + 2s TTL 内存缓存(`cache.go`:key=path,value+expiry,mutex 保护)。每个 data 路由先查 `GetSiteSettings().PublicPageEnabled`,false→404(theme 除外)。peer IP 限流复用 `peerHost` 模式。注册:
```go
func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /public/v1/summary", h.gate(h.Summary))
	mux.HandleFunc("GET /public/v1/nodes", h.gate(h.Nodes))
	mux.HandleFunc("GET /public/v1/nodes/{pid}", h.gate(h.NodeDetail))
	mux.HandleFunc("GET /public/v1/nodes/{pid}/latency", h.gate(h.Latency))
	mux.HandleFunc("GET /public/v1/theme", h.themeOnly(h.Theme)) // 不受总开关 404 影响
}
```
`gate` 包装:限流 + 总开关检查 + 缓存。
- [ ] **Step 4: 运行 → PASS** + Checkpoint

### Task E4: main.go 装配 publicapi

**Files:**
- Modify: `cmd/server/main.go`

- [ ] **Step 1: 装配** — 在 SPA catch-all **之前**注册:
```go
	publicapi.NewHandler(&publicapi.Service{Store: s}).Register(mux)
```
并把 `/public/` 前缀加入 `internal/webui/webui.go` 的 `isReservedAPIPath`(避免 SPA 吞掉):
```go
	if strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/v1/") || strings.HasPrefix(p, "/public/") {
		return true
	}
```
- [ ] **Step 2: Checkpoint** — `go build ./cmd/server` + `go test ./internal/server/... -v` 全绿。

---

## 阶段 F — Agent 探测执行

### Task F1: TCP 拨测器

**Files:**
- Create: `internal/agent/probe/probe.go`
- Test: `internal/agent/probe/probe_test.go`

- [ ] **Step 1: 测试** — 起一个 `net.Listen("tcp","127.0.0.1:0")`,断言 `Probe(ctx, addr, 3s)` 返回非负 RTT;对一个已关闭端口断言返回 error(调用方记 nil rtt);超时地址(用不可路由 `10.255.255.1:9`)在 timeout 内返回 error。
```go
func TestProbeSuccessAndFailure(t *testing.T) {
	ln, _ := net.Listen("tcp", "127.0.0.1:0"); defer ln.Close()
	go func(){ for { c, e := ln.Accept(); if e != nil { return }; c.Close() } }()
	rtt, err := Probe(context.Background(), ln.Addr().String(), 3*time.Second)
	if err != nil || rtt < 0 { t.Fatalf("want ok rtt, got %v %v", rtt, err) }
	if _, err := Probe(context.Background(), "127.0.0.1:1", 500*time.Millisecond); err == nil {
		t.Fatal("closed port must error")
	}
}
```

- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现**
```go
// Package probe performs unprivileged TCP handshake latency measurement.
package probe

import ("context"; "net"; "time")

// Probe dials addr over TCP and returns the handshake round-trip in milliseconds.
func Probe(ctx context.Context, addr string, timeout time.Duration) (float64, error) {
	d := net.Dialer{Timeout: timeout}
	dctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	start := time.Now()
	conn, err := d.DialContext(dctx, "tcp", addr)
	if err != nil { return 0, err }
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	_ = conn.Close()
	return rtt, nil
}

// Target is one probe target pushed via config hint.
type Target struct{ ID, Address string }

// RunAll probes every target concurrently and returns results (nil RTT on failure).
func RunAll(ctx context.Context, targets []Target, timeout time.Duration) []Result {
	out := make([]Result, len(targets))
	var wg sync.WaitGroup
	for i, t := range targets {
		wg.Add(1)
		go func(i int, t Target) {
			defer wg.Done()
			rtt, err := Probe(ctx, t.Address, timeout)
			if err != nil { out[i] = Result{TargetID: t.ID, RTT: nil}; return }
			r := rtt; out[i] = Result{TargetID: t.ID, RTT: &r}
		}(i, t)
	}
	wg.Wait()
	return out
}

type Result struct { TargetID string; RTT *float64 }
```
需 import `sync`。

- [ ] **Step 4: 运行 → PASS** + Checkpoint(`go test ./internal/agent/probe/ -v`)

### Task F2: agent 读取 config_hint 的 probe_targets

**Files:**
- Modify: `internal/agent/transport/wss.go`(readLoop 提取 probe_targets,经回调上报给 run 层)
- Modify: `internal/agent/transport/https.go`(解析 202 响应体 config_hint)
- Test: `internal/agent/transport/wss_test.go`(追加)

- [ ] **Step 1: 测试** — 构造服务端发送含 probe_targets 的 config_hint,断言 WSSClient 的 `OnConfigHint` 回调收到 targets 列表。
- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — `WSSClient` 加字段 `OnConfigHint func([]protocol.ProbeTargetHint)`(在 protocol 定义共享的 `ProbeTargetHint{ID,Address}`,或复用 stream 的;为避免依赖循环,在 protocol 包定义)。readLoop 中当前忽略 config_hint 的分支改为解析并回调:
```go
	if t, _ := resp["type"].(string); t == "config_hint" {
		if c.OnConfigHint != nil {
			c.OnConfigHint(parseProbeTargets(resp["probe_targets"]))
		}
		continue
	}
```
`parseProbeTargets` 把 `[]any` map 解析为 `[]protocol.ProbeTargetHint`。HTTPS 侧在 Post 成功解析 202 body,若含 config_hint 同样回调。
> 需在 `internal/protocol` 加 `type ProbeTargetHint struct{ ID, Address string }`,stream 与 transport 共用,消除重复。Task C1 的 stream.ProbeTargetHint 改为 `= protocol.ProbeTargetHint` 别名或直接复用。

- [ ] **Step 4: 运行 → PASS** + Checkpoint

### Task F3: run 循环接线探测

**Files:**
- Modify: `cmd/agent/run.go`
- Test: `cmd/agent/run_test.go`(追加,注入假 collector+sender,断言 batch.Probes 被填充)

- [ ] **Step 1: 测试** — 注入一个记录型 sender + 预置 probe targets(通过模拟 OnConfigHint),推进一次采样,断言 enqueue 的 batch.Probes 含预期 target 的结果。
- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — run 层维护 `atomic.Value` 保存当前 targets;WSSClient.OnConfigHint 更新它;`collectOnce` 之后对 targets 调 `probe.RunAll(ctx, targets, 3s)`,把 `[]probe.Result` 映射为 `[]protocol.ProbeResult` 塞进 batch.Probes 再 `ValidateMetricBatch`+enqueue。探测在采样节奏内执行(10s)。目标为空则跳过。
- [ ] **Step 4: 运行 → PASS** + Checkpoint(`go test ./cmd/agent/ -v`)

### Task F4: 采样默认值 15s→10s

**Files:**
- Modify: `internal/config/config.go`(`DefaultSampleInterval = 10 * time.Second`)
- Modify: `internal/config/config_test.go`(更新断言默认值)
- Modify: `deploy/examples/agent.yaml`、`docs/configuration.md`(注释更新)

- [ ] **Step 1:** 改常量 + 更新受影响测试断言(搜索 `15 * time.Second` 默认相关处)。
- [ ] **Step 2:** Run `go test ./internal/config/ -v` → PASS
- [ ] **Step 3: Checkpoint** — `go test ./...` 全绿(仅此项可能波及多处默认值断言,逐一修正)。

---

## 阶段 G — 前端

### Task G1: 公开数据层 + 类型

**Files:**
- Create: `web/src/api/publicClient.ts`, `web/src/api/publicTypes.ts`
- Test: `web/src/api/publicClient.test.ts`

- [ ] **Step 1: 测试** — mock fetch,断言 `getPublicNodes()` 走 GET `/public/v1/nodes`、**不带 credentials/CSRF 头**、解析 JSON。
- [ ] **Step 2: 运行 → FAIL**(`npm run test` in web/)
- [ ] **Step 3: 实现** — `publicClient.ts` 纯 `fetch(path)`(无 cookie 依赖、无 401 跳转);`publicTypes.ts` 映射 PublicNodeView/Summary/LatencySeries。
- [ ] **Step 4: 运行 → PASS**

### Task G2: 主题系统(站点层 + 背景层)

**Files:**
- Create: `web/src/theme/siteTheme.tsx`, `web/src/components/AppBackground.tsx`
- Modify: `web/src/styles/tokens.css`, `web/src/styles/app.css`
- Test: `web/src/theme/siteTheme.test.tsx`

- [ ] **Step 1: 测试** — mock `/public/v1/theme` 返回 `{theme_color:'green',panel_style:'frosted',bg_type:'none'}`,断言 provider 在 `:root` 设置 `--brand` 对应绿色、`data-panel="frosted"`。
- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — `SiteThemeProvider` 拉取主题写 CSS 变量(色板 map:blue/violet/green/amber/red/cyan/pink → 具体 hex + 派生 hover/soft);`AppBackground` 按 bg_type 渲染 `<video muted loop autoplay playsinline>` / `background-image` / 无。tokens.css 增加 `--brand`、`--panel-bg`、`--panel-blur`、`--status-online/offline/alert`(状态色固定不接 brand)。app.css 增加 `.node-card`、面板质感 `[data-panel]`、掉线态 `.node-card--offline`(灰边框+遮罩+徽标)。
- [ ] **Step 4: 运行 → PASS**

### Task G3: NodeCard 三形态 + CardStyleToggle

**Files:**
- Create: `web/src/components/NodeCard.tsx`, `web/src/components/CardStyleToggle.tsx`
- Test: `web/src/components/NodeCard.test.tsx`

- [ ] **Step 1: 测试** — 同一 props 下 `variant='ring'|'compact'|'bars'` 都渲染别名/状态/流量;`online=false` 时容器含 `node-card--offline` 且显示"暂时下线";CardStyleToggle 点击切换并写 localStorage(key `sm-card-style`)。
- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — NodeCard 渲染三分支(ring:三 conic-gradient 环;compact:内联细直条行;bars:四直条);掉线态套遮罩、冻结(不订阅刷新)。CardStyleToggle 三态按钮存 localStorage,初值来自站点 default_card_style。
- [ ] **Step 4: 运行 → PASS**

### Task G4: 公开页面(总览 + 详情 + 延迟曲线)

**Files:**
- Create: `web/src/pages/public/PublicLayout.tsx`, `PublicOverviewPage.tsx`, `PublicNodeDetailPage.tsx`
- Test: `web/src/pages/public/PublicOverviewPage.test.tsx`

- [ ] **Step 1: 测试** — mock publicClient,断言总览渲染统计条(在线/离线/告警/总数)+ 卡片网格 + 右上角形态切换;详情页渲染 CPU/内存/时区/磁盘/流量 + 延迟图(多序列图例用 label)。
- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — TanStack Query 轮询 `/public/v1/summary`+`/nodes`(10s);详情页查 `/nodes/{pid}` + `/nodes/{pid}/latency`,复用 `MetricChart`(uPlot)多序列渲染,颜色按序分配。掉线卡冻结:该卡 query `enabled:false`。
- [ ] **Step 4: 运行 → PASS**

### Task G5: 路由拆分(公开 `/` + 管理 `/admin/*`)

**Files:**
- Modify: `web/src/App.tsx`
- Modify: `web/src/components/AppShell.tsx`(nav 链接 `/admin/...`)、`web/src/hooks/useAuth.tsx`(401 跳 `/admin/login`)、`web/src/pages/LoginPage.tsx`(成功跳 `/admin`)、`web/src/pages/SettingsPage.tsx`(登出跳 `/admin/login`)
- Test: `web/src/App.test.tsx`(新建,验证路由)

- [ ] **Step 1: 测试** — 未登录访问 `/admin` → 跳 `/admin/login`;访问 `/` 渲染公开总览(无需登录);`/login` 重定向到 `/admin/login`。
- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — App.tsx:
```tsx
<Routes>
  <Route element={<PublicLayout />}>
    <Route index element={<PublicOverviewPage />} />
    <Route path="nodes/:pid" element={<PublicNodeDetailPage />} />
  </Route>
  <Route path="/admin/login" element={<LoginPage />} />
  <Route path="/login" element={<Navigate to="/admin/login" replace />} />
  <Route path="/admin" element={<RequireAuth />}>
    <Route element={<AppShell />}>
      <Route index element={<FleetPage />} />
      <Route path="agents/:id" element={<AgentDetailPage />} />
      <Route path="enroll" element={<EnrollPage />} />
      <Route path="settings" element={<SettingsPage />} />
    </Route>
  </Route>
  <Route path="*" element={<Navigate to="/" replace />} />
</Routes>
```
全站 nav/link 前缀改 `/admin`;RequireAuth 未认证跳 `/admin/login`。公开区不挂 useAuth。
- [ ] **Step 4: 运行 → PASS**

### Task G6: 管理详情页"公开展示配置"编辑区 + Settings 分区

**Files:**
- Modify: `web/src/pages/AgentDetailPage.tsx`, `web/src/pages/SettingsPage.tsx`
- Modify: `web/src/api/client.ts`(加 profile/probe-targets/site-settings 调用)
- Test: 各自 `.test.tsx` 追加

- [ ] **Step 1: 测试** — AgentDetail 编辑区:改别名/地区/流量上限/口径/公开开关 PUT profile;增删探测目标(第 6 个禁用/报错)。Settings:外观区改主题色/质感/背景 URL/默认卡片 PUT site-settings;公开页总开关切换;非 https 背景 URL 前端即时校验提示。
- [ ] **Step 2: 运行 → FAIL**
- [ ] **Step 3: 实现** — 表单 + mutation(带 CSRF,复用现有 client.ts 模式)。Settings 分区:外观 / 公开展示页 / 会话与登出。
- [ ] **Step 4: 运行 → PASS** + `npm run build` + `tsc` 通过

---

## 阶段 H — E2E、安全回归、容量、文档

### Task H1: Playwright 路径迁移 + 公开区用例

**Files:**
- Modify: `web/e2e/global-setup.ts`(登录路径 `/admin/login`,enroll 后设 alias/profile 以便公开页有数据)
- Modify: `web/e2e/login.spec.ts`, `web/e2e/agent-detail.spec.ts`(路径 `/admin/*`)
- Create: `web/e2e/public.spec.ts`

- [ ] **Step 1: 写公开区用例** — 未登录访问 `/` 看到统计条与至少一张节点卡;点卡片进 `/nodes/:pid` 看到 CPU/内存 + 延迟图容器;`/admin` 未登录跳登录;管理员设别名后公开页显示该别名(非真实主机名);切换卡片形态 DOM 变化。
- [ ] **Step 2: 运行** — `cd web && npm run test:e2e`
Expected: 全部通过(含既有 + 新公开用例)
- [ ] **Step 3: 修正** 直至绿。

### Task H2: 安全回归测试(Go)

**Files:**
- Create: `tests/e2e/public_security_test.go`

- [ ] **Step 1: 用例** —
  1. 公开接口整段响应体不含任一 agent 的真实 hostname / agent_id / probe address / 任意凭证串。
  2. `public_page_enabled=false` 时 `/public/v1/nodes` 404;开启后 200。
  3. 无 cookie 打 `/api/v1/admin/agents/{id}/profile` → 401;带 agent `Authorization` → 401。
  4. `/public/v1/nodes/{pid}/latency` 图例只含 label,不含 address。
  5. public_id 与真实 agent_id 不相等;用真实 agent_id 当 pid 请求 → 404。
- [ ] **Step 2: 运行** — `go test ./tests/e2e/ -run Public -v` → PASS
- [ ] **Step 3: Checkpoint**

### Task H3: 容量复跑(100 节点 @10s + 5 探测目标)

**Files:**
- Modify: `cmd/loadsim/main.go`(可选:支持每 agent N 个 probe 结果附带上报以模拟真实负载)
- Modify: `docs/testing.md`(更新实测表:10s 采样 + 探测)

- [ ] **Step 1:** loadsim 增加 `--probes N` 生成 N 个假 probe 结果附在每批(TargetID 用占位;服务端归属校验会丢弃未注册 target,故容量测试可单独建真实 target 或接受丢弃路径——测吞吐即可)。
- [ ] **Step 2:** 跑 100 节点 @10s、10 分钟,记录 p50/p95/p99;确认 p95 < 200ms。
- [ ] **Step 3:** 把结果写入 `docs/testing.md` 验收表(替换/追加 10s 行)。

### Task H4: 文档更新

**Files:**
- Modify: `docs/security.md`(新增:公开页威胁模型、投影白名单、public_id、探测滥用判断、限流)
- Modify: `docs/protocol.md`(config_hint 增加 probe_targets;MetricBatch 可选 probes;仍无 exec 通道)
- Modify: `docs/configuration.md`(采样默认 10s;站点主题/公开页配置说明)
- Modify: `docs/testing.md`(公开区 E2E、安全回归清单、容量表)

- [ ] **Step 1:** 逐文件补写上述小节(每处 1-3 段,明确"公开面 0 写接口""敏感字段服务端物理隔绝""agent 仍无监听/无特权")。
- [ ] **Step 2: 最终 Checkpoint(全量验证矩阵)** —
```
C:/Users/Admin/go-sdk/go/bin/go.exe fmt ./...
C:/Users/Admin/go-sdk/go/bin/go.exe vet ./...
C:/Users/Admin/go-sdk/go/bin/go.exe test ./...
GOOS=linux GOARCH=amd64 C:/Users/Admin/go-sdk/go/bin/go.exe build ./cmd/agent ./cmd/server
cd web && npm run test && npx tsc --noEmit && npm run build && npm run test:e2e
```
Expected: 全绿。

---

## 自审记录(spec 覆盖核对)

- 公开暴露级别 A + 别名/地区/速度/流量上限/进度条 → A3(profile)、E1/E2(投影)、G3/G4(卡片/页面) ✅
- 点进详情 + 多目标延迟曲线(颜色区分,label 可设默认节点N) → A5(series)、E2(latency)、G4(uPlot) ✅
- TCP 探测、每节点≤5、10s、不 ICMP/不服务器主动 → A4、C1、F1-F3 ✅
- config_hint 下发(WSS 推送 + HTTPS 响应体) → C2、C3、F2 ✅
- 探测归属校验防伪造 → A4(ProbeTargetBelongsTo)、B2 ✅
- 采样 15s→10s → F4 ✅
- 站点主题(背景 URL/预设色/质感)+ 个人 light/dark + 状态色不跟随 → D3、G2、G3 ✅
- 面板质感默认磨砂可切 → D3、G2 ✅
- 卡片默认 ring 右上可切 A/C + 掉线冻结遮罩 → G3、G4 ✅
- 公开总开关默认关 → A1/A2、E3 ✅
- public_id 脱敏 → A2、E1、H2 ✅
- 路由 `/` 公开 + `/admin` 管理 + `/login` 重定向 → G5 ✅
- 安全隔离(投影白名单/限流/缓存/编辑全鉴权) → E1/E3、H2 ✅
- 配置归属(站点→Settings,单节点→详情页) → G6 ✅
- retention 纳管 probe_sample → A5 ✅
- bg_url 强制 https → D3、G6 ✅

**类型一致性核对:** `PublicNodeView`(E1)、`ProbeResult`(B1)、`ProbeTargetHint`(protocol,F2 统一)、`ConfigHint.ProbeTargets`(C1)、`NodeProfile`/`ProbeTarget`/`ProbeSampleIn`/`ProbeSeries`(store A2-A5)—— 各任务引用一致。
