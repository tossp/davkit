# davkit

独立的 TypeScript DAV、日历与联系人处理库。一个 npm 包，划分为 DAV 通信、iCalendar 和 vCard 三个模块，不依赖 Pi 或 MCP。

核心功能已通过自动测试及打包安装验证，采用 [MIT 许可证](LICENSE)。npm 正式版本通过 GitHub CI OIDC 发布，实际发布证据见任务清单；当前不代表完整标准兼容或真实服务验收。

## 本地开发

运行基线：Node.js 24 或以上，ESM。运行依赖仅为 `@xmldom/xmldom`，用于 XML 解析；构建使用 TypeScript，测试使用 `node:test`。

```sh
npm ci
npm run check
npm test
npm run test:package
```

`test:package` 构建并打包到临时目录，以干净消费者安装验证三个运行入口与类型声明，结束后清理该临时目录。它会从 npm registry 安装包依赖和开发工具，不访问 DAV 服务。

## GitHub CI 构建包

已配置 [Package 工作流](.github/workflows/package.yml)：主分支推送、面向主分支的 PR 或手动触发后，使用 Node.js 24 运行类型检查、全仓测试和干净消费者安装验证，全部成功才上传同一个已验证的 `.tgz`。仓库为私有的 `tossp/davkit`；首次远程 CI 构建及下载产物的干净安装已验收。

构建产物名称包含提交 SHA、运行 ID 和尝试次数，保存 30 天。可登录 GitHub，从对应 Actions 运行页的 Artifacts 中下载并解压，再安装其中的包；这不是匿名永久下载，也不是 npm、GitHub Packages 或 Release 发布。

本地复现并保留通过验证的安装包：

```sh
npm run test:package -- artifacts
```

在其他消费者项目中安装，路径替换为实际下载或构建出的包：

```sh
npm install /path/to/davkit-0.3.0.tgz
```

## npm 安装与发布

包名为 **`davkit`**，三个导入路径保持不变。安装当前正式版：

```sh
npm install davkit
```

如需已发布的预览版，可显式安装 `davkit@0.1.0-rc.0`。

- 首包以一次性短期授权发布 `0.1.0-rc.0` 到 `next`，之后由 GitHub CI 使用 OIDC 发布 `0.1.0` 到 `latest`。只有从 npm registry 安装验收后，才说明对应 npm 交付已完成；预发布阶段不依赖 `latest`。
- 已准备 [Publish npm 工作流](.github/workflows/publish.yml)，仅 `v*` 标签触发，要求标签与版本一致、包未标记 private，并通过类型检查、测试及干净安装；发布 job 下载同次构建的已验证 `.tgz`，不重新打包，不配置长期 npm key。
- 操作者需在首包存在后配置 Trusted Publisher：`tossp` / `davkit` / `publish.yml`，环境名留空，明确允许 `npm publish`。普通 main/PR 的 Package 工作流仍只构建，不发布。
- 采用 MIT 许可，随包保留本项目 LICENSE 和第三方来源声明。公开 npm 包中的 JavaScript 可被下载，私有源码仓库不隐藏其分发内容，也不提供 npm provenance。

范围、临时授权安全要求、两阶段发布及注册表验收见 [执行计划](docs/C00.执行计划.md#2026-11-06-npm-首包与可信发布准备)。

## 当前入口

- `davkit/dav`：`DavClient`、资源与集合类型，以及 `DavError`、`DavConflictError`、`DavProtocolError`。
- `davkit/ical`：`parseCalendar`、`buildCalendarComponent`、`updateCalendarComponent`、`assertCalendarResourceIdentity`、`validateCalendarResource`、`parseCalendarTime`、`parseCalendarDuration`、`expandEvents`，以及保留的 `updateEventSummary`。
- `davkit/vcard`：`parseContact`、`buildContact`、`updateContact`、`validateContact`，以及保留的 `updateContactName`。

在仓库中构建后可使用上述自引用；其他项目可安装明确版本的 npm 包或本仓库生成的 `.tgz`。时间标量、联系人首值/解码投影及整资源身份守卫从 0.2.0 起提供，0.1.0 不包含这些增量；实际发布验收状态见任务清单。

### 独立内容校验（0.3.0 新增）

以下入口从 `0.3.0` 起提供，`0.2.0` 不包含；发布验收状态以 [任务清单](docs/000.TODO.md#整资源校验增量) 为准。

```js
import { buildCalendarComponent, validateCalendarResource } from 'davkit/ical';
import { buildContact, parseContact, validateContact } from 'davkit/vcard';

const calendar = buildCalendarComponent({ kind: 'VEVENT',
  properties: ['DTSTART:20261102T090000Z', 'RRULE:FREQ=DAILY;COUNT=2'] });
const calendarCheck = validateCalendarResource(calendar);

const card = buildContact({ name: '合成联系人', properties: ['REV:not-a-time'] });
const readable = parseContact(card); // 仍可读取原文和可解析字段，不自动改正 REV。
const contactCheck = validateContact(readable.raw); // valid 为 false，issues 定位 REV。
```

两个入口无网络、不修改或重新序列化输入；返回 `{ valid, issues }`，结果类型 `ContentValidationResult`、`ContentValidationIssue` 从两个内容子路径导出。问题包含稳定代码、`invalid/unsupported` 类别、固定安全说明、组件树索引和属性名，不携带原始值或异常正文。校验不展开无限重复；旧读取、编辑及 DAV 传输入口不被自动收紧。

调用方先明确并确认修正；刷新 REV 等受管字段前先查看源诊断，不能借正常刷新覆盖源错误，再对最终整份候选校验，通过才条件写入。源不合规不代表必须拒绝一切可表达的修正；无法表达或无法确认则停写。合法扩展不因未知被任意判错，已知但无法安全核验的语义返回 `unsupported`，不能当成完整合规。实际范围与边界见 [设计](docs/B00.规划设计.md#独立整资源校验)，不是全 RFC 验证认证。

### 内容编辑（无网络访问）

```js
import { updateEventSummary } from 'davkit/ical';
import { updateContactName } from 'davkit/vcard';

const calendar = [
  'BEGIN:VCALENDAR', 'VERSION:2.0',
  'BEGIN:VEVENT', 'UID:synthetic-event', 'SUMMARY:旧标题',
  'END:VEVENT', 'END:VCALENDAR', '',
].join('\r\n');
const editedEvent = updateEventSummary(calendar, { uid: 'synthetic-event' }, '新标题');

const card = [
  'BEGIN:VCARD', 'VERSION:4.0', 'FN:旧显示姓名',
  'N:合成;联系人;;;', 'END:VCARD', '',
].join('\r\n');
const editedContact = updateContactName(card, '新显示姓名');
```

编辑仅替换指定属性，保留未编辑属性、参数、分组和组件；新值会转义并按 UTF-8 字节折行。事件按 UID 选择；不传 `recurrenceId` 只选主事件，传入时按展开折行后的原始 RECURRENCE-ID 属性值精确选择。联系人姓名指 FN，不自动同步 N。目标必须存在且唯一，联系人限单张 vCard 3.0/4.0；不支持的目标编码或值类型会报错。

### 联系人创建与属性组编辑

```js
import { buildContact, parseContact, updateContact } from 'davkit/vcard';

const original = buildContact({ name: '合成联系人', uid: 'synthetic-contact',
  properties: ['N:合成;联系人;;;', 'EMAIL:one@example.invalid', 'EMAIL:two@example.invalid'] });
const updated = updateContact(original, { name: '新显示姓名',
  properties: ['work.EMAIL;TYPE=work:new@example.invalid'], removeProperties: ['N'] });
const contact = parseContact(updated);
const emailTypes = contact.properties.find(property => property.name === 'EMAIL')?.parameters.get('TYPE');
```

- `properties` 接收未折行的完整逻辑属性，按基本名整体替换；`removeProperties` 删除对应属性组。未知属性、未编辑二进制、分组和参数保留。
- N/ADR/ORG 的已解码 `components` 保留分号段；N/ADR 的每段还保留逗号列表，ORG 每段只含一个字符串。NICKNAME/CATEGORIES 的 `items` 保留列表项及空项，不压平结构。`rawValue` 始终保留；不支持的编码、非 TEXT 类型或非法转义不提供新投影。标量 `value` 原语义不变，URI 不反转义；参数是 Map，4.0 解码 RFC 6868。
- 创建默认 4.0 和 UUID，身份明确写为 TEXT；读取缺失 UID 时不补建，普通编辑不能改变 UID/VERSION。不自动推导 N 或刷新 REV。
- 3.0 要求唯一 FN，4.0 的 `name` 操作首个 FN。未支持的旧编码非身份属性作为不透明原值保留；FN/UID 本身不能解码或新输入编码不支持时明确报错。

### 联系人首值编辑与解码投影

```js
import { buildContact, parseContact, updateContact } from 'davkit/vcard';

const original = buildContact({ name: '合成联系人', uid: 'synthetic-first',
  properties: ['work.EMAIL;TYPE=work:first@example.invalid', 'EMAIL:second@example.invalid',
    'ORG:旧公司;旧部门'] });
const updated = updateContact(original, { firstProperties: {
  email: 'new@example.invalid', org: ['测试,甲', '研发部'], note: '说明',
} });
const org = parseContact(updated).properties.find(p => p.name === 'ORG');
console.log(org.components); // [['测试,甲'], ['研发部']]
// 首 EMAIL 保留 work 分组与 TYPE；第二个 EMAIL 原样保留。
```

`firstProperties` 支持 `email/tel/org/note`，只处理源顺序第一行；不存在时新增，`null` 仅删首行，空字符串（ORG 为 `['']`）写空值，ORG 空数组报错。原组和参数保留；不支持编码或 VALUE 的目标即使删除也报错。同名首值和整组操作不能同时指定，原 `properties` 仍整体替换同名组。

既有首值编辑的 TEL 投影约定为：3.0 phone-number、4.0 URI；显式 VALUE 优先，不自动加 `tel:`，URI/phone 输入须单行。这不代表 RFC 6350 §6.4.1 要求无 VALUE 的普通 TEL 必须为 URI；新独立校验区分默认自由文本和显式 URI，不改变旧编辑处理。插件自行决定电话规范化；搜索遍历 `components/items` 叶字符串或标量 `value`，不把缺省投影的旧编码 `rawValue` 当作已解码文本。

### 日历组件与提醒

```js
import { buildCalendarComponent, parseCalendar, updateCalendarComponent } from 'davkit/ical';

const original = buildCalendarComponent({ kind: 'VEVENT', uid: 'synthetic-event', summary: '合成日程',
  properties: ['DTSTART;TZID=Asia/Shanghai:20261102T090000', 'DURATION:PT1H'],
  alarms: ['BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:合成提醒\r\nEND:VALARM\r\n'] });
const updated = updateCalendarComponent(original, { kind: 'VEVENT', uid: 'synthetic-event' },
  { summary: '新标题', properties: ['LOCATION:合成地点'], alarms: [] });
const resource = parseCalendar(updated);
```

- `kind` 支持 VEVENT、VTODO、VJOURNAL。结构读取保留完整属性、原文、时区和提醒，坏业务日期仍可检查；它不是时间投影或全规范验证器。
- 完整逻辑属性通过 `properties` 按基本名整体替换，`removeProperties` 删除；`summary`/`description`/`location`/`status` 接受 `null` 删除。普通编辑不能改变 UID/RECURRENCE-ID。
- 未指定 `recurrenceId` 只选择主件；通用入口可用裸值或完整逻辑属性行选择已有例外，歧义时报错。结构结果的 `recurrenceId` 是完整逻辑行；不支持 RANGE 编辑或隐式创建例外。
- 提醒未提供则保留、空集合则清空；VEVENT/VTODO 可整体替换。新 DISPLAY 提醒校验 ACTION、TRIGGER 和 DESCRIPTION；新建及实际通用写入检查相对提醒所需的 DTSTART、DTEND/DUE 或 DTSTART+DURATION，删除时间属性时须同步修复或清空依赖提醒。不提供提醒调度或所有 ACTION 的完整语义验证。
- 创建默认生成 UUID 和 UTC DTSTAMP。实际通用写入验证整份资源已支持字段，要求唯一 UTC DTSTAMP 和显式 DTEND 严格晚于 DTSTART；可用完整属性修复，不自动刷新修订元数据。无改动返回原文，旧标题入口行为不变。

### 时间表示

```js
import { parseCalendarTime, parseCalendarDuration } from 'davkit/ical';

const date = parseCalendarTime('20261102', { valueType: 'DATE' });
const local = parseCalendarTime('20261102T090000'); // floating，不绑定主机时区
const zoned = parseCalendarTime('20261102T090000', { tzid: 'Asia/Shanghai' });
const duration = parseCalendarDuration('P1DT2H'); // {days: 1, seconds: 7200}
```

DATE 和 floating 不生成隐式 UTC 瞬间；已解析的 UTC/IANA 时间提供 `epochMilliseconds`。未知时区及 DST 不存在/歧义时间保留原值，通过 `unresolvedReason` 明示不能解析。日历天与精确秒数分开表达，跨 DST 的 P1D 不等于 PT24H；不编译自定义 VTIMEZONE。

### 保留式时间编辑

```js
import { buildCalendarComponent, updateCalendarComponent } from 'davkit/ical';

const original = buildCalendarComponent({ kind: 'VEVENT', uid: 'synthetic-time',
  properties: ['DTSTART;TZID=Asia/Shanghai;X-KEEP=yes:20261102T090000', 'DURATION:PT1H'] });
const updated = updateCalendarComponent(original, { kind: 'VEVENT', uid: 'synthetic-time' },
  { start: { value: '20261103T020000Z' } }); // 原 TZID 和 X-KEEP 保留，值变为 20261103T100000
```

- `start/end/due` 对应 DTSTART/DTEND/DUE；日记日期使用 `start`，`end` 仅用于 VEVENT，`due` 仅用于 VTODO。
- 字符串按已有属性形态解释：DATE 为 `20261102`，floating/TZID 为 `20261102T090000`，UTC 为 `20261102T090000Z`。目标不存在时必须提供显式对象 `{value, valueType?, tzid?}`，DATE 需声明 `valueType: 'DATE'`。
- 对象声明源时间，可在 UTC 与可解析 IANA TZID 之间转换，输出仍沿用已有表示和全部参数。DATE/floating 仅接受相同种类，不从瞬间截取日期、不猜解释时区。未知 TZID、DST gap/fold（包括转换后歧义）拒绝；不编译自定义时区。
- `undefined` 保留，`null` 删除，空串报错；删除后仍需满足既有组件和提醒时间依赖。重复属性、同名完整属性或删除冲突报错。精确例外选择及不隐式创建例外的规则不变。

### 有界事件展开

```js
import { buildCalendarComponent, expandEvents } from 'davkit/ical';

const calendar = buildCalendarComponent({ kind: 'VEVENT', uid: 'synthetic-series',
  properties: ['DTSTART;TZID=Asia/Shanghai:20261102T090000', 'DURATION:PT1H', 'RRULE:FREQ=DAILY;COUNT=3'] });
const occurrences = expandEvents(calendar, {
  start: '20261102T000000Z', end: '20261105T000000Z', timeZone: 'Asia/Shanghai', maxCandidates: 100000,
});
```

仅展开单资源内的 VEVENT，支持七种频率、标准 BY*、RDATE/EXDATE、已有移动及取消例外。窗口为 UTC 基本格式的半开区间，按实际重叠筛选；DATE/floating 由显式 `timeZone` 解释。结果的 `recurrenceId` 为原实例值，`startInstant`/`endInstant` 为比较用毫秒数，不按移动后的开始时间合并身份。

默认候选预算 100000，包含周期扫描和内部组合，超出即抛错而不返回截断结果。多个 RRULE、EXRULE、RDATE PERIOD、RANGE、未知时区和 DST 歧义明确失败；不编译 VTIMEZONE，不展开 VTODO/VJOURNAL。

### 日历整资源删除前身份校验

```js
import { assertCalendarResourceIdentity, buildCalendarComponent } from 'davkit/ical';

const raw = buildCalendarComponent({ kind: 'VTODO', uid: 'synthetic-delete' });
assertCalendarResourceIdentity(raw, { kind: 'VTODO', uid: 'synthetic-delete' });
// 校验成功返回 undefined，否则抛错；本函数不发请求。
```

调用方获准删除后，先 GET 完整原文，再用此守卫确认全部业务组件属于预期 kind/UID，最后用同次 GET 的强 ETag 调用既有 `client.delete(url, etag)`。允许同身份主件及例外、合法共享时区和提醒；拒绝其他身份、重复/歧义身份、未知或错位/更深嵌套组件。它检查完整组件树，不依赖 `parseCalendar` 的筛选结果；不替代用户授权或全标准验证。混合不可比较的例外时钟、已知 DST gap/fold 保守拒绝，不编译自定义时区。

### DAV 条件更新

```js
import { DavClient, DavConflictError } from 'davkit/dav';
import { updateEventSummary } from 'davkit/ical';

// 调用方显式提供端点及可选 basicAuth，不读取配置或凭据文件。
async function renameEvent(baseUrl, resourceUrl, uid, summary) {
  const client = new DavClient({ baseUrl });
  const resource = await client.get(resourceUrl);
  if (!resource.etag) throw new Error('服务未返回 ETag，不能执行条件更新');
  const data = updateEventSummary(resource.data, { uid }, summary);
  try {
    return await client.update(resource.url, data, resource.etag, 'text/calendar; charset=utf-8');
  } catch (error) {
    if (error instanceof DavConflictError) {
      // 调用方重新读取并协调冲突；不自动覆盖或重试写入。
    }
    throw error;
  }
}
```

`discover('calendar' | 'addressbook')` 支持 principal/home-set、直接集合和调用方提供的集合根，不猜测提供商路径。`get(url)` 返回文本、ETag 和内容类型。`create(url, data, contentType)` 使用 `If-None-Match: *`，`update(url, data, etag, contentType)` 和 `delete(url, etag)` 只接受单个强 ETag 并使用 `If-Match`；通配符 `*`、弱标签 `W/"..."`、标签列表和非法格式会在请求前抛 `TypeError`。创建和更新返回新 ETag 或 `null`；删除仅接受已完成的 200/204。下一次操作应重新读取资源，缺失或弱 ETag 不能作为条件更新或删除的版本凭证。

`query(collectionUrl, kind, options?)` 返回 XML 解码后的资源文本，CR/CRLF 可能按 XML 规则规范化为 LF；不保证源文本行尾不变。需要保留源文本的编辑流程应先 `get(resource.url)`，再用 GET 返回的文本和 ETag 编辑、条件写回。可组合以下过滤条件：

- 日历：`component`（VEVENT/VTODO/VJOURNAL）、`start`/`end`（基本 UTC 格式、半开窗口）、`uid`（区分大小写精确身份）。提供过滤而未指定组件时默认 VEVENT。
- 联系人：`uid`（精确身份）、`text`（不区分大小写的 FN 子串），两者求交集。
- CalDAV UID 子串候选、CardDAV 必需的大小写折叠匹配规则候选均作本地区分大小写的最小身份核验；未指定 UID 时不解析内容。联系人 URI 身份不作 TEXT 反转义，损坏或歧义身份明确报错。查询不请求服务端重复展开。

请求和服务器返回的 href 限同源 HTTP(S)，不能包含 URL 凭据或 fragment；href 按响应地址解析。本阶段拒绝自动重定向，单请求超时 30 秒。失败状态不会报告成功，412 单独抛出冲突错误。没有隐式发现、后台请求、凭据存储或日志输出。

## 当前边界

- 本地核心功能已验收，发布状态、差异与证据见任务清单；本库未独立验收真实服务及插件接入。
- 保留某项属性不等于完整解释其语义或提供全资源标准认证。
- 未实现 DAV 增量同步、重定向恢复和其他认证方式。
- 自动验证仅使用合成内容和本地 HTTP 服务；尚无真实服务、插件或生产验收。
- 本项目使用 [MIT 许可证](LICENSE)，第三方版权及必要许可见 [来源声明](THIRD_PARTY_NOTICES.md)。

## 开发入口

- [需求与完成标准](docs/A00.需求分析.md)
- [模块边界与当前接口](docs/B00.规划设计.md)
- [执行计划](docs/C00.执行计划.md)
- [任务与当前状态](docs/000.TODO.md)
