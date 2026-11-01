# davkit

独立的 TypeScript DAV、日历与联系人处理库。一个 npm 包，划分为 DAV 通信、iCalendar 和 vCard 三个模块，不依赖 Pi 或 MCP。

阶段二最小流程已实现；仍为 `private` 开发包，未发布 npm。当前实现不是完整的 CalDAV、iCalendar 或 vCard 功能交付。

## 本地开发

运行基线：Node.js 24 或以上，ESM。运行依赖仅为 `@xmldom/xmldom`，用于 XML 解析；构建使用 TypeScript，测试使用 `node:test`。

```sh
npm ci
npm run check
npm test
npm run test:package
```

`test:package` 构建并打包到临时目录，以干净消费者安装验证三个运行入口与类型声明，结束后清理该临时目录。它会从 npm registry 安装包依赖和开发工具，不访问 DAV 服务。

## 当前入口

- `davkit/dav`：`DavClient`、资源与集合类型，以及 `DavError`、`DavConflictError`、`DavProtocolError`。
- `davkit/ical`：`updateEventSummary(raw, {uid, recurrenceId?}, summary)`。
- `davkit/vcard`：`updateContactName(raw, name)`。

在仓库中构建后可使用上述自引用；其他本地项目需先安装本仓库生成的包。不要将 `npm install davkit` 当作本项目的安装方式。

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

`discover('calendar' | 'addressbook')` 通过 principal 和 home-set 查找集合；`query(collectionUrl, kind)` 查询集合原始内容；`get(url)` 返回文本、ETag 和内容类型。`create(url, data, contentType)` 使用 `If-None-Match: *`，`update(url, data, etag, contentType)` 使用 `If-Match`；成功写入返回新 ETag 或 `null`。下一次编辑应重新读取资源，不能将缺失 ETag 当成无条件更新许可。

请求和服务器返回的 href 限同源 HTTP(S)，不能包含 URL 凭据或 fragment；href 按响应地址解析。本阶段拒绝自动重定向，单请求超时 30 秒。失败状态不会报告成功，412 单独抛出冲突错误。没有隐式发现、后台请求、凭据存储或日志输出。

## 当前边界

- 未实现完整的日程、待办、日记和联系人解析、创建与字段编辑。
- 保留时区、提醒和重复属性，不等于已实现时间解释、重复展开或全资源语义验证。
- 未实现 DAV 删除、增量同步、可配置查询过滤、重定向恢复和其他认证方式。
- 自动验证仅使用合成内容和本地 HTTP 服务；尚无真实服务、插件或生产验收。
- 本项目发布许可证尚待确认；参考来源及必要许可见 [来源声明](THIRD_PARTY_NOTICES.md)。

## 开发入口

- [需求与完成标准](docs/A00.需求分析.md)
- [模块边界与当前接口](docs/B00.规划设计.md)
- [执行计划](docs/C00.执行计划.md)
- [任务与当前状态](docs/000.TODO.md)
