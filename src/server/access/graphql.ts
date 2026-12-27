// What the CMS may ask GitHub's GraphQL for. The token behind it is the site's, not the person's,
// so a query must stay inside the site's repository and the only mutation is saving.
// Not a full parser: it reads the structure and refuses whatever it does not recognize.

const TOKEN = /[\s,\uFEFF]+|#[^\n\r]*|"""(?:\\"""|[\s\S])*?"""|"(?:\\.|[^"\\\n\r])*"|\.\.\.|[_A-Za-z]\w*|-?\d[\w.+-]*|[{}()[\]:$!=@|&]/y
const NAME = /^[_A-Za-z]/
// Fields that lead from a repository to other things its token may see.
// Also the credentials GitHub gives out as one more field (`tempCloneToken`).
const OUTSIDE = /token$|^(temp|(head|base)?repositor|timeline|closing|source$|organization|owner$|parent$|fork|template|gist|search|viewer$|node$|nodeById|starred|stargazers|watch|package|project|sponsor|enterprise|team|secret|deployKeys|collaborators|invitation|members|user$|assignableUsers|mentionableUsers)/i
// `author { user { login } }` is how the CMS names who made a commit: allowed with only these inside.
const USER_FIELDS = new Set([':', 'login', 'databaseId', 'id', 'name', 'avatarUrl', '__typename'])

function tokenize (text: string): string[] | null {
  const tokens: string[] = []
  TOKEN.lastIndex = 0
  for (let at = 0; at < text.length; at = TOKEN.lastIndex) {
    const token = TOKEN.exec(text)?.[0]
    if (!token) return null
    if (!/^[\s,#\uFEFF]/.test(token)) tokens.push(token)
  }
  return tokens
}

// Index after the group that opens at `at`, or -1.
function skip (tokens: string[], at: number, open: string, close: string): number {
  let depth = 0
  for (let index = at; index < tokens.length; index++) {
    if (tokens[index] === open) depth++
    else if (tokens[index] === close && --depth === 0) return index + 1
  }
  return -1
}

const same = (tokens: string[], at: number, expected: string[]) => expected.every((token, index) => tokens[at + index] === token)
const REPOSITORY = [['(', 'owner', ':', '$', 'owner', 'name', ':', '$', 'repo', ')'], ['(', 'name', ':', '$', 'repo', 'owner', ':', '$', 'owner', ')']]
const COMMIT = ['createCommitOnBranch', '(', 'input', ':', '$', 'input', ')', '{']

function insideOnly (tokens: string[], from: number, to: number): boolean {
  for (let index = from; index < to; index++) {
    const token = tokens[index]!
    if (token === '(') {
      index = skip(tokens, index, '(', ')') - 1
      if (index < 0) return false
      continue
    }
    if (!NAME.test(token)) continue
    // An alias gives any name to a field: what counts is the field.
    if (tokens[index + 1] === ':') continue
    if (token === 'user' && tokens[index + 1] === '{') {
      const end = skip(tokens, index + 1, '{', '}')
      if (end < 0 || !tokens.slice(index + 2, end - 1).every(name => USER_FIELDS.has(name))) return false
      index = end - 1
      continue
    }
    if (OUTSIDE.test(token)) return false
  }
  return true
}

// 'query', 'commit' or null (refused). One operation, without fragments of its own.
export function operationOf (text: string): 'query' | 'commit' | null {
  const tokens = tokenize(text)
  if (!tokens || (tokens[0] !== 'query' && tokens[0] !== 'mutation')) return null
  let at = 1
  if (NAME.test(tokens[at] ?? '')) at++
  if (tokens[at] === '(') at = skip(tokens, at, '(', ')')
  if (at < 0 || tokens[at] !== '{') return null
  const end = skip(tokens, at, '{', '}')
  // Nothing after the operation: no second one, no fragments.
  if (end !== tokens.length) return null
  at++
  if (tokens[0] === 'mutation') {
    if (!same(tokens, at, COMMIT)) return null
    const close = skip(tokens, at + COMMIT.length - 1, '{', '}')
    return close === end - 1 && insideOnly(tokens, at + COMMIT.length, close) ? 'commit' : null
  }
  if (tokens[at] !== 'repository') return null
  const args = REPOSITORY.find(list => same(tokens, at + 1, list))
  if (!args) return null
  const body = at + 1 + args.length
  const close = tokens[body] === '{' ? skip(tokens, body, '{', '}') : -1
  return close === end - 1 && insideOnly(tokens, body + 1, close - 1) ? 'query' : null
}
