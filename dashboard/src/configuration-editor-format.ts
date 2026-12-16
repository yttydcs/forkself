// Validate without reserializing JavaScript numbers: configuration IDs and
// large integer literals must survive a whitespace-only formatting operation.
export function formatConfigurationJSON(source: string): string {
  JSON.parse(source)
  const tokens = source.match(/"(?:\\[\s\S]|[^"\\])*"|[{}[\],:]|[^\s{}[\],:]+/g) ?? []
  let result = '', depth = 0, previous = ''
  function append(value: string) {
    if (result.length + value.length > 1_048_576) throw new RangeError('JSON格式化结果超过1048576字符，内容未更改。')
    result += value
  }
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token === '{' || token === '[') {
      append(token)
      depth++
      if (depth > 256) throw new RangeError('JSON嵌套超过256层，内容未更改。')
      if (tokens[index + 1] !== (token === '{' ? '}' : ']')) append(`\n${'  '.repeat(depth)}`)
    } else if (token === '}' || token === ']') {
      depth--
      if (previous !== (token === '}' ? '{' : '[')) append(`\n${'  '.repeat(depth)}`)
      append(token)
    } else if (token === ',') append(`,\n${'  '.repeat(depth)}`)
    else if (token === ':') append(': ')
    else append(token)
    previous = token
  }
  return result
}
