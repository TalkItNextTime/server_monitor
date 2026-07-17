# 公开展示页与主题系统 · 设计文档

日期:2026-07-15
状态:已获用户逐节批准,待最终复核
范围:Server Monitor v1 增量功能——公网无鉴权只读展示页、TCP 延迟探测、站点级主题自定义

---

## 1. 目标与非目标

### 目标
1. 提供一个**公网可访问、无需登录**的只读展示页,展示脱敏后的节点状态。
2. 所有**编辑操作仍严格要求管理员登录**(别名、探测目标、主题、流量上限等)。
3. Agent 端 **TCP 出站探测**:向管理员设定的目标测握手 RTT,在公开详情页绘制多目标延迟曲线。
4. **站点级主题**:背景图/视频(外部 URL)、预设主题色板、面板质感,公开页与管理区共用;保留个人 light/dark。
5. 指标采样默认 **15s → 10s**(现有合法下限,无需改校验);探测频率 10s。

### 非目标(明确排除)
- ICMP ping(需特权,违背最小权限 agent);服务器主动 ping 节点(违背"agent 只出站"红线)。
- 采样 5s(数据量 ×3,本期不做;如未来需要须重跑容量验证)。
- 背景素材上传(只支持外部 URL)。
- 自由取色器(只用预校对比度的预设色板)。
- 多用户/访客权限体系(公开页无账号概念)。

## 2. 已确认的需求决定(逐条经用户拍板)

| # | 决定 |
|---|------|
| 1 | 公开页暴露级别:汇总统计条 + 脱敏节点列表(别名制) |
| 2 | 别名后台可编辑,如"美国1/日本7";未设别名回退 `node-<hash6>`,**绝不**回退真实主机名 |
| 3 | 公开卡片显示:别名、地区/国旗、状态、上下行速度、月流量用量/上限进度条 |
| 4 | 流量上限可配,口径可选 上行/下行/合计 |
| 5 | 延迟 = agent 对设定目标的 **TCP 握手 RTT**(用户会用 CDN 连中心,ping 中心测不准,故测自定目标) |
| 6 | 探测目标**每节点各自配置**(`host:port`,≤5 个),探测频率 10s,超时 3s |
| 7 | 公开卡片**不直接显示延迟**;点进详情页看多目标延迟曲线,不同目标不同颜色 |
| 8 | 探测目标标签后台可设,未设默认"节点1/2/3…";**公开侧永不暴露目标真实地址** |
| 9 | 采样频率 15s→10s(方案 A,不放开 5s) |
| 10 | 主题作用域:站点级(后台配、进库、公开页+管理区共用)+ 个人 light/dark 叠加 |
| 11 | 背景素材:外部 URL;视频静音循环 |
| 12 | 主题色:预设色板(6–8 个);状态语义色(在线绿/掉线灰/告警红)**不跟随**主题色 |
| 13 | 面板质感:默认磨砂玻璃,后台可切 实心/磨砂/高透明 |
| 14 | 卡片形态:默认圆环仪表卡(B),母容器右上角可切 紧凑行(A)/圆环卡(B)/直条明细卡(C);选择存 localStorage |
| 15 | 掉线态:保留最后上报数据 + 灰边框 + 灰遮罩 + "暂时下线"徽标,冻结刷新,不生成占位 |
| 16 | 公开页顶部有总览统计条(在线/离线/告警/总数) |
| 17 | 掉线判定沿用现有 3 分钟无上报 |
| 18 | 公开卡片显示地区/国旗(ISO 3166-1 alpha-2 代码) |
| 19 | 配置归属:站点级(主题/公开页开关)→ Settings 页分区;单节点(别名/地区/流量上限/探测目标)→ 该节点管理详情页 |
| 20 | 公开数据接口采用**方案 1:独立 /public/* + 服务端白名单投影** |
| 21 | 公开 URL 用脱敏 `public_id`(HMAC 哈希),不暴露真实 agent_id |
| 22 | 路由:公开页 = 根路径 `/`;管理后台整体迁到 `/admin/*`;`/login` 重定向 `/admin/login` |

## 3. 数据模型(新增迁移 `0005_public_display.sql`)

### node_profile(每 agent 一行)
```sql
agent_id            TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
public_id           TEXT NOT NULL UNIQUE,   -- base32(HMAC-SHA256(public_id_secret, agent_id))[:12]
alias               TEXT NOT NULL DEFAULT '',
region_code         TEXT NOT NULL DEFAULT '',      -- ISO 3166-1 alpha-2
public_enabled      INTEGER NOT NULL DEFAULT 1,
traffic_limit_bytes INTEGER NOT NULL DEFAULT 0,    -- 0 = 不限
traffic_meter       TEXT NOT NULL DEFAULT 'total', -- 'rx'|'tx'|'total'
sort_weight         INTEGER NOT NULL DEFAULT 0,
updated_at          TEXT NOT NULL
```

### probe_target(每 agent ≤5 行,服务端校验)
```sql
id         TEXT PRIMARY KEY,   -- uuid
agent_id   TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
label      TEXT NOT NULL DEFAULT '',   -- 公开图例;空则按序号"节点N"
address    TEXT NOT NULL,              -- host:port,仅下发 agent,绝不进公开投影
enabled    INTEGER NOT NULL DEFAULT 1,
created_at TEXT NOT NULL
```

### probe_sample(时序,随 retention 7 天清理)
```sql
agent_id  TEXT NOT NULL,
target_id TEXT NOT NULL REFERENCES probe_target(id) ON DELETE CASCADE,
ts        TEXT NOT NULL,
rtt_ms    REAL,               -- 连接失败为 NULL
-- INDEX (agent_id, ts)
```

### site_settings(单行,id=1)
```sql
id                  INTEGER PRIMARY KEY CHECK (id = 1),
public_page_enabled INTEGER NOT NULL DEFAULT 0,   -- 默认关,升级安全
theme_color         TEXT NOT NULL DEFAULT 'blue',
panel_style         TEXT NOT NULL DEFAULT 'frosted',  -- 'solid'|'frosted'|'transparent'
bg_type             TEXT NOT NULL DEFAULT 'none',     -- 'none'|'image'|'video'
bg_url              TEXT NOT NULL DEFAULT '',
default_card_style  TEXT NOT NULL DEFAULT 'ring',     -- 'ring'|'compact'|'bars'
updated_at          TEXT NOT NULL
```

要点:公开属性用独立表而非 agents.metadata JSON——字段需被投影白名单精确挑选,独立表更安全清晰。`public_page_enabled` 默认 0:已部署实例升级后不会突然把数据暴露到公网,需管理员显式开启。`public_id_secret` 为随机 32 字节,首次需要时生成并存入 site_settings(不依赖可选的 master_key),仅用于 public_id 派生,泄露不影响凭证体系。

## 4. 后端接口

### 4.1 公开接口(无鉴权,新包 internal/server/publicapi)
```
GET /public/v1/summary                       {online, offline, attention, total}
GET /public/v1/nodes                         PublicNodeView[]
GET /public/v1/nodes/{public_id}             PublicNodeDetail
GET /public/v1/nodes/{public_id}/latency     多目标延迟序列(默认 1h,最大 24h)
GET /public/v1/theme                         站点主题(视觉字段)
```
- 总开关关闭 → 除 `/theme` 外全部 404。
- 限流:60 req/min/IP(复用 ratelimit.FixedWindow),超限 429。
- 数据响应做 2–3s 服务端缓存(采样 10s,足够实时)。

### 4.2 投影白名单(安全命脉)
```go
type PublicNodeView struct {
    PublicID string; Alias string; Region string
    Online bool; Status string
    CPUPercent, MemPercent, DiskPercent *float64
    RxBps, TxBps *float64
    TrafficUsedBytes, TrafficLimitBytes *int64; TrafficMeter string
    LastSampleTS string
}
// 明确不含:hostname、IP、agent_id、agent_version、探测地址、metadata、凭证类
```
硬规则:独立 struct 不复用 AgentView;别名回退 `node-<hash6>` 不回退 hostname;URL 用 public_id。
延迟接口只回 `label`("到香港"/"节点2"),永不回 address。

### 4.3 管理接口(RequireAdmin + CSRF,扩展 adminapi)
```
GET/PUT   /api/v1/admin/agents/{id}/profile
GET/POST  /api/v1/admin/agents/{id}/probe-targets     (≤5 校验)
DELETE    /api/v1/admin/agents/{id}/probe-targets/{tid}
GET/PUT   /api/v1/admin/site-settings
```
校验:region_code 必须是 2 字母或空;bg_url 必须 https(防混合内容);address 必须 host:port 且端口 1–65535;traffic_meter 枚举;theme_color/panel_style/card_style 枚举。

## 5. 探测:下发与回传(不破坏"只出站")

### 下发
扩展现有 config_hint(仍是"配置提示",非指令,无 exec 通道):
```json
{"type":"config_hint","sample_interval_seconds":10,"revision":7,
 "probe_targets":[{"id":"uuid1","address":"1.2.3.4:443"}]}
```
- WSS:目标变更 → revision 递增 → 向活跃连接推新 hint;重连时带最新。
- HTTPS 轮询:`POST /v1/agent/metrics` 的 202 响应体附带同样 config_hint。

### Agent 执行(新包 internal/agent/probe)
- 每 10s 一轮,`net.DialTimeout("tcp", addr, 3s)` 测握手 RTT 即关。失败记 NULL。
- 无特权、≤5 并发、3s 超时保证一轮收敛。
- 结果附在下一次 MetricBatch 可选字段 `probes:[{target_id,rtt_ms}]`,不新开连接。

### 服务端入库
ingest 校验 target_id 归属该 agent(防伪造)后写 probe_sample。

### 滥用审视
管理员可让 agent TCP 连任意地址——等同管理员本可 SSH 上机自行探测,非新增风险;约束(仅管理员、≤5、10s、只握手)写入 docs/security.md。

## 6. 前端

### 6.1 路由
```
/                → 公开总览(统计条+卡片网格,无鉴权)
/nodes/:pid      → 公开节点详情
/admin/login     → 登录页(旧 /login 重定向至此)
/admin/*         → RequireAuth 管理区(Fleet/详情/Enroll/Settings)
```
公开区独立数据层 `api/publicClient.ts`(纯 GET、无凭证、无 401 跳转),不引 useAuth。

### 6.2 主题两层叠加
- 站点层(GET /public/v1/theme):主题色/面板质感/背景 → CSS 变量挂 :root(--brand、--panel-bg、--panel-blur…)。
- 个人层(localStorage):light/dark 切 data-theme,机制不变。
- 背景层 `<div class="app-bg">` 固定铺满:video(静音循环)/image/none;公开区与管理区共用。
- 状态语义色为固定变量(--status-online/offline/alert),不接主题色。

### 6.3 卡片
`<NodeCard variant='ring'|'compact'|'bars'>` 同数据异形态;母容器右上 `<CardStyleToggle>` 三态,存 localStorage,初值取站点 default_card_style。
掉线态:`.node-card--offline` 灰边框+半透明灰遮罩+"暂时下线 · N 分钟前"徽标;保留最后数据、冻结该卡刷新、整体灰度;不生成占位。

### 6.4 详情页
- 公开详情:信息块(CPU/内存/时区/磁盘/流量)+ 底部延迟曲线(uPlot 多序列,每目标一线一色,图例用 label)。时区取自现有 `Traffic.Timezone`(每批已上报的 IANA 时区),无需协议改动。
- 管理详情(AgentDetailPage):新增"公开展示配置"编辑区(别名/地区/流量上限/口径/公开开关/探测目标)。

### 6.5 Settings 分区
外观(色板/质感/背景/默认卡片,含现有 light/dark)、公开展示页(总开关/链接预览)、保留会话与登出。

## 7. 安全边界汇总

1. 编辑面 100% 在 RequireAdmin+CSRF 之后;公开面 0 写接口。
2. 公开数据由独立投影 struct 白名单挑选,敏感字段物理隔绝;新增字段默认不公开。
3. public_id 脱敏,真实 agent_id 不进公开 URL/JSON。
4. 探测地址只存在于管理接口与 agent 下发通道。
5. 公开接口限流 60/min/IP + 2–3s 缓存;反代/CDN 层建议再加一道。
6. public_page_enabled 默认 0,显式开启才暴露。
7. agent 仍只出站、无监听、无特权(TCP connect 无需 capability)。
8. bg_url 强制 https。

## 8. 兼容与迁移

- 采样默认 15s→10s:改 config.DefaultSampleInterval,在 10–60s 合法区间内,老 agent 配置不受影响(下次拿到 config_hint 才会切)。
- MetricBatch 加可选 probes 字段:老 agent 不发、新服务端兼容;协议版本号不必升(向后兼容的可选字段)。
- 路由迁移:管理页移 /admin,`/login`→`/admin/login` 重定向;现有 Playwright 用例路径断言同步更新。
- node_profile 懒创建:agent 首次被编辑公开属性或首次出现在公开列表时生成(public_id 即时可算)。

## 9. 测试策略

- Go 单测:投影白名单(断言序列化结果无 hostname/ip/address 字样)、public_id 生成与反查、总开关 404、限流 429、probe_target ≤5 校验、ingest 校验 target 归属、config_hint 携带 probe_targets、agent probe RTT/超时/失败路径。
- Vitest:NodeCard 三形态、掉线冻结遮罩、CardStyleToggle 持久化、主题 CSS 变量应用、publicClient 无凭证。
- Playwright E2E:未登录访问 `/` 看到公开页;点卡片进详情看延迟图例;`/admin` 未登录跳登录;编辑别名后公开页反映;切换卡片形态;主题背景/色板切换生效。
- 安全回归:公开接口响应全文不含 hostname/agent_id/address/凭证;管理接口无 cookie 401;agent 头打管理接口 401。
- 容量:100 节点 @10s 采样 + 每节点 5 探测目标,重跑 loadsim 确认 p95 仍 <200ms(此前 @15s p95 16.6ms,余量大)。

## 10. 实施切分建议(供写计划参考)

1. 迁移 + store 层(4 表 + retention 纳管 probe_sample)
2. 管理接口(profile/probe-targets/site-settings)+ 测试
3. 公开投影 + publicapi + 限流/缓存/开关 + 测试
4. config_hint 扩展 + agent probe + ingest 入库 + 测试
5. 前端路由迁移(/admin)+ publicClient + 主题系统
6. 公开页 UI(统计条/三形态卡片/掉线态/详情+延迟曲线)
7. Settings/AgentDetail 编辑区
8. E2E + 安全回归 + 容量复跑 + 文档(security/protocol/configuration)
