/**
 * The model-facing text this plugin writes: the primer that turns a fresh child
 * Session into the Sidebar side conversation, the review request, and the
 * compact records mirrored from the main conversation.
 *
 * Everything here is pure text assembly so the wording can be reviewed and
 * tested without a Harness runtime. The prompts state the one rule the product
 * depends on and cannot enforce structurally: a reviewer inspects, it never
 * edits. Write the workspace is shared, so an unqualified reviewer could
 * silently change what the main conversation owns.
 */

/** Character bound for one mirrored record. */
const MIRROR_CHARS = 700

/**
 * Resolve the prompt language from a browser locale tag.
 * @param {unknown} locale - a BCP 47 tag such as `zh-CN`.
 * @returns {'zh' | 'en'} the prompt language.
 */
export function resolveLanguage(locale) {
  return typeof locale === 'string' && /^en\b/i.test(locale.trim()) ? 'en' : 'zh'
}

/**
 * Interpolate `{name}` placeholders.
 * @param {string} template - the template text.
 * @param {Record<string, string | number>} variables - replacement values.
 * @returns {string} the filled text.
 */
function fill(template, variables) {
  return template.replace(/\{(\w+)\}/g, (match, name) => (
    variables[name] === undefined ? match : String(variables[name])
  ))
}

/**
 * Bound one block of text for a mirror record.
 * @param {string} text - source text.
 * @param {number} limit - character bound.
 * @returns {string} the text, ellipsized when longer.
 */
function clip(text, limit = MIRROR_CHARS) {
  const normalized = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : ''
  return normalized.length > limit ? `${normalized.slice(0, limit)}…` : normalized
}

const AUX_PRIMER = {
  zh: `你现在在 DeepSeek Harness 的「侧边对话」里。你是主对话之外的一名独立助手，不是主对话本身。

规则：
- 你和主对话不共享上下文：它的系统提示、工具结果、内部推理你都看不到。
- 主对话里用户发出的消息和助手的答复，会以「主对话镜像」的上下文形式送到你这里；只依据这些镜像和用户在这里对你说的话回答，不要臆测主对话没说过的事。
- 你和主对话共用同一个工作目录：{cwd}。需要核对文件时可以读取，但不要在这里改写主对话正在处理的文件。
- 回答简洁直接，先给结论再给依据。

以下是主对话此前的最近 {count} 条消息（更早的没有保留）：
{mirror}`,
  en: `You are the side conversation of a DeepSeek Harness Session. You are an independent assistant beside the main conversation, not the main conversation itself.

Rules:
- You share no context with the main conversation: its system prompt, tool results and internal reasoning are invisible to you.
- Messages the user sends there, and replies the assistant produces there, reach you as "main conversation mirror" context. Answer only from those records and from what the user says to you here; never invent what the main conversation did.
- You share the main conversation's working directory: {cwd}. Read files there when you need evidence, but do not rewrite files the main conversation is working on.
- Be direct: conclusion first, evidence second.

The last {count} messages of the main conversation (older ones are not retained):
{mirror}`,
}

const NO_MIRROR = {
  zh: '（暂无：主对话还没有发出消息）',
  en: '(none yet: the main conversation has not sent a message)',
}

/**
 * One compact record standing for a main-conversation message.
 * @param {{ language: 'zh' | 'en', role: 'user' | 'assistant', turn: number, text: string }} input - record facts.
 * @returns {string} the label and the bounded text on one line.
 */
export function mirrorRecord({ language, role, turn, text }) {
  const head = language === 'en'
    ? (role === 'user' ? `[Main conversation #${turn} · user]` : `[Main conversation #${turn} · assistant]`)
    : (role === 'user' ? `[主对话 #${turn} · 用户]` : `[主对话 #${turn} · 助手]`)
  return `${head} ${clip(text)}`
}

/**
 * The primer that opens the side conversation.
 * @param {{
 *   language: 'zh' | 'en',
 *   cwd: string,
 *   mirror: readonly string[],
 * }} input - conversation facts.
 * @returns {string} the child Session's first user message.
 */
export function buildAuxPrimer({ language, cwd, mirror }) {
  const body = mirror.length === 0 ? NO_MIRROR[language] : mirror.join('\n')
  return fill(AUX_PRIMER[language], {
    cwd: cwd === undefined || cwd === null || cwd.length === 0 ? '(unknown)' : cwd,
    count: mirror.length,
    mirror: body,
  })
}

const REVIEW_PROMPT = {
  zh: `你是一名独立的审查者，负责复核另一个会话（主对话）刚刚做完的一次工作。你没有参与那项工作，也不继承它的任何上下文：下面这些材料就是你能看到的全部来龙去脉。

## 主对话收到的指令
{user}

## 主对话助手的收尾说明
{assistant}

## 这一轮记录到的工作区改动
{changes}

## 你的环境
- 工作目录：{cwd}，与主对话共享，直接读取文件核对即可。
- 主对话使用的模型与推理强度：{route}
- 你与主对话不共享上下文，但这不妨碍你在同一份工作区里取证。

## 审查要求
1. 先用三行以内复述你理解的用户意图与验收标准，作为审查基准。
2. 核对成果是否符合预期：该做的做了吗，边界情况处理了吗，有没有偏题、漏项或以偏概全。
3. 找缺陷和明显错误：逻辑错误、异常路径、空值与越界、接口或类型不匹配、会导致运行失败或数据错误的写法。
4. 看设计是否合理：职责划分与耦合、重复、命名、是否违背项目里既有的约定与风格。
5. 判断验证是否充分：有没有能跑的验证（测试、命令、手动步骤），结论是否可复现。
6. 这是只读审查：不要修改、创建或删除任何文件，也不要重跑这项工作。需要证据时读取文件、搜索、运行只读命令。

## 输出格式（Markdown）
结论：通过 / 需要修改 / 有风险 —— 一句话说明理由

### 发现
- [严重|一般|建议] \`文件:行\` 问题是什么，为什么是问题，建议怎么改

### 已核对
- 简短列出你实际检查过的文件、命令与验证结果

### 不确定
- 无法确认的点，说明还缺什么证据

如果没有发现问题，就写「未发现需要修改的问题」，并说明你检查了什么。`,
  en: `You are an independent reviewer. Another Session (the main conversation) has just finished a piece of work, and your job is to check it. You did not take part in that work and you inherit none of its context: the material below is everything you know about it.

## The instruction the main conversation received
{user}

## The assistant's closing note
{assistant}

## Workspace changes recorded for that turn
{changes}

## Your environment
- Working directory: {cwd}. It is shared with the main conversation, so read files directly.
- The model and reasoning effort the main conversation uses: {route}
- You share no context with the main conversation, but you can still gather evidence in the same workspace.

## What to check
1. Restate the user's intent and acceptance criteria in three lines or fewer; this is your baseline.
2. Whether the result does what was asked: is anything missing, overreaching, or out of scope?
3. Defects and obvious errors: logic errors, unhandled paths, null/bounds mistakes, interface or type mismatches, anything that would fail at run time or corrupt data.
4. Design quality: responsibility and coupling, duplication, naming, and consistency with the project's existing conventions.
5. Whether the verification is convincing: runnable tests, commands or manual steps, and whether the conclusion is reproducible.
6. This is a read-only review. Do not create, modify or delete any file, and do not redo the work. Read files, search, and run read-only commands when you need evidence.

## Output format (Markdown)
Verdict: pass / needs changes / risky — one sentence of reasoning

### Findings
- [blocker|issue|suggestion] \`file:line\` what is wrong, why it matters, and what to change

### Checked
- A short list of the files, commands and verification results you actually inspected

### Uncertain
- What you could not confirm, and which evidence is missing

If you find nothing to change, say "No changes needed" and state what you checked.`,
}

const NO_ASSISTANT = {
  zh: '（这一轮没有留下文字说明，请从工作区改动和代码本身判断成果）',
  en: '(this turn left no written note; judge the result from the workspace changes and the code itself)',
}

const NO_CHANGES = {
  zh: '（这一轮没有记录到文件改动：要么没有改文件，要么改动来自命令行而不在记录范围内）',
  en: '(no file changes were recorded for this turn: either nothing was edited, or the edits happened through shell commands outside the recorder)',
}

const NO_USER = {
  zh: '（没有找到对应的用户指令）',
  en: '(the matching user instruction was not found)',
}

/**
 * Render the changed-file block of a review request.
 * @param {{ language: 'zh' | 'en', changes: object | undefined }} input - recorded changes.
 * @returns {string} one line per file, plus totals.
 */
export function changesBlock({ language, changes }) {
  if (changes === undefined || changes === null) return NO_CHANGES[language]
  const files = Array.isArray(changes.files) ? changes.files : []
  const lines = files.map(file => {
    const marks = file.binary === true ? 'binary' : file.oversized === true ? 'oversized' : `+${file.added ?? 0} −${file.deleted ?? 0}`
    return `- \`${file.display}\` ${marks}`
  })
  const head = language === 'en'
    ? `${changes.total ?? files.length} changed file(s), +${changes.added ?? 0} −${changes.deleted ?? 0} in total:`
    : `共 ${changes.total ?? files.length} 个文件，+${changes.added ?? 0} −${changes.deleted ?? 0}：`
  return [head, ...lines].join('\n')
}

/**
 * The review request that opens a reviewer Session.
 * @param {{
 *   language: 'zh' | 'en',
 *   cwd: string,
 *   route: string,
 *   turn: object,
 * }} input - the selected message and its environment.
 * @returns {string} the reviewer Session's first user message.
 */
export function buildReviewPrompt({ language, cwd, route, turn }) {
  const user = turn.user.text.length > 0 ? turn.user.text : NO_USER[language]
  const assistant = turn.assistant.text.length > 0
    ? clip(turn.assistant.text, 6000)
    : NO_ASSISTANT[language]
  return fill(REVIEW_PROMPT[language], {
    user,
    assistant,
    changes: changesBlock({ language, changes: turn.changes }),
    cwd: cwd === undefined || cwd === null || cwd.length === 0 ? '(unknown)' : cwd,
    route: route === undefined || route === null || route.length === 0 ? '(unknown)' : route,
  })
}
