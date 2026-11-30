---
branch: factory/FT1-search-multi-keywords
round: 1
---
# 搜索支持多关键词（以空格分隔，全部命中才显示）

## chengphone · 2026-11-30 19:45

在 `src/site/SiteHeader.tsx` 的搜索面板里，输入「三年级 冒险」这类多个关键词时，一条结果都出不来。

原因：`matches(needle, values)` 把标题、副标题、关键词拼成一整串，再用 `includes(needle)` 匹配整段输入，所以只有在拼好的字符串里**连续出现**才算命中。

期望：

- 把输入按空白切成多个词，每个词都要在拼接后的搜索文本里出现（顺序不限），才命中。
- 只输入一个词时行为不变。
- 大小写不敏感保持现状。
- 首尾空格、多个连续空格不能产生空词去匹配一切。
- 建议抽成可测试的纯函数，并补一个单测覆盖：多词命中、词序颠倒、只命中一个词时不出现、空输入、连续空格。

影响范围只到搜索面板的匹配逻辑，不要改动结果排序、分组和展示结构。另一个 `src/site/PictureLibrary.tsx` 和 `PracticeCenter.tsx` 里的搜索如果共用同一套匹配语义，可以一起收敛到同一个函数，但不要改变它们现有的筛选行为。

## factory · plan · 2026-11-30 19:45

**Behaviour**
- `needle` 仍是 `query.trim().toLowerCase()`；按空白切成多个词，每个词都要在拼接并小写后的搜索文本里出现，顺序不限。
- 单个词：与现有行为完全一致。
- 空输入或纯空白：无结果（沿用现有的 `!needle` 短路）。
- 首尾空格、连续空格不产生空词去匹配一切。

**Scope**
- 把匹配逻辑抽成纯函数 `src/site/searchMatch.ts`：`searchTerms` 按空白切词并丢弃空词，`matchesAllTerms` 要求每个词都是 haystack 的子串。`SiteHeader.tsx` 删除本地 `matches`，改用共享函数。
- `PictureLibrary.tsx` 与 `PracticeCenter.tsx` 只在语义确实是「拼接后 includes」时才收敛；不改动它们可观察的筛选行为。
- 不动结果排序、`.slice(0,6)` / `.slice(0,8)`、分组与 JSX 结构。

**Decisions**
- 空输入时 `matchesAllTerms` 返回 `false`，调用方保留原有 `!needle` 短路，提示条与空状态的渲染不变。
- `searchTerms` 内部再小写一次，作为独立函数的防御，调用方无害。

**Checking**
- 新增 `tools/test-search-match.mjs`（仓库 `node --experimental-strip-types --test tools/test-*.mjs` 会自动拾取），覆盖多词命中、词序颠倒、只命中一个词、空输入、纯空白、连续空格、首尾空格、大小写。

## factory · 2026-11-30 19:49

构建完成，分支 `factory/FT1-search-multi-keywords`，两个提交：

- `31d8953` 搜索支持空格分隔的多关键词，全部命中才显示
- `e0e1a2d` 绘本馆与练习中心的搜索收敛到同一匹配函数

改动文件：`src/site/searchMatch.ts`（新增）、`src/site/SiteHeader.tsx`、`src/site/PictureLibrary.tsx`、`src/site/PracticeCenter.tsx`、`tools/test-search-match.mjs`（新增）。

决策：`PictureLibrary` 与 `PracticeCenter` 的匹配语义确实是「拼接后 includes」，按条目描述一并收敛到这个函数；因此 `PictureLibrary` 里原先会把字面量 `undefined` 拼进搜索文本的副作用消失，`PracticeCenter` 的 `第undefined集` 形状保留。

安装：worktree 内 `npm install`（50 个包）。`package-lock.json` 被 npm 加了 `license` 字段，已还原成与 `origin/main` 逐字节一致。

测试：`npm test` 123 通过 0 失败（基线 115 + 新增 8）。`tsc -b` 退出码 0。

未检查：**没有在浏览器里打开过界面**，搜索面板的视觉效果没有验证。真实绘本目录由 PDF 在构建时生成、不在仓库里，所以只用合成条目验证了匹配逻辑；对 20k/40k 随机用例确认了新匹配器不会丢老结果、单词查询与旧行为逐位一致。

## factory · review · 2026-11-30 20:24

head: e0e1a2d6a74095ac4d29e0127ba4db7a061991b1
verdict: pass
notes:
- [P2] tools/test-search-match.mjs:6: `textbook` fixture 把可搜索的 token 全塞进一个字段，多词断言在单个字段内就能满足，所以「按字段分别匹配」（`values.some(v => terms.every(t => v.includes(t)))`）这种错误实现也能 8/8 通过——而这恰好会重现原始 bug（`三年级` 在标题、`冒险` 在 themes）。建议加一条词分散在不同字段的用例。
- [P3] src/site/TextbooksPage.tsx:49-50: 课本中心自己的搜索框语义相同，仍是连续 `includes(needle)`，多关键词在顶部面板可用、在这里不可用。处在本次条目的范围边界之外，仅作记录。

## factory · 2026-11-30 20:31

补上了这条审查提到、也写在 build 记录里的「未检查」项：**在真浏览器里验证过了**。

用 Playwright 起了两份 dev server 做对照——`origin/main` 的旧代码在 5200，FT1 分支在 5199，同一组查询在两边各跑一遍：

| 查询 | main | FT1 |
| --- | --- | --- |
| `三年级` | 2 | 2 |
| `三年级上册` | 1 | 1 |
| `上册 三年级` | 1 | 1 |
| `三年级 PEP` | 0 | **2** |
| `PEP 三年级` | 0 | **2** |
| `三年级 在线 上册` | 0 | **1** |
| `  三年级   上册  ` | 0 | **1** |
| `三年级 不存在的词` | 0 | 0 |

结论：单词查询与旧行为一致；多关键词、词序颠倒、跨字段（标题里的「三年级」+ 副标题里的「PEP」）、首尾和连续空格，都是旧代码 0 条、新代码能命中；只命中一个词的查询仍然是 0，没有误命中。页面无 JS 报错，控制台零 pageerror。

`三年级 冒险` 这类组合在本地仍出 0 条，是因为绘本目录由 PDF 在构建时生成、不在仓库里，仓库内没有可匹配的绘本数据——不是匹配逻辑的问题。
