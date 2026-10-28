import { PrismLight as SyntaxHighlighter } from 'react-syntax-highlighter'
import type { SyntaxHighlighterProps } from 'react-syntax-highlighter'
import bash from 'react-syntax-highlighter/dist/esm/languages/prism/bash'
import c from 'react-syntax-highlighter/dist/esm/languages/prism/c'
import cpp from 'react-syntax-highlighter/dist/esm/languages/prism/cpp'
import csharp from 'react-syntax-highlighter/dist/esm/languages/prism/csharp'
import css from 'react-syntax-highlighter/dist/esm/languages/prism/css'
import docker from 'react-syntax-highlighter/dist/esm/languages/prism/docker'
import go from 'react-syntax-highlighter/dist/esm/languages/prism/go'
import ini from 'react-syntax-highlighter/dist/esm/languages/prism/ini'
import java from 'react-syntax-highlighter/dist/esm/languages/prism/java'
import javascript from 'react-syntax-highlighter/dist/esm/languages/prism/javascript'
import json from 'react-syntax-highlighter/dist/esm/languages/prism/json'
import makefile from 'react-syntax-highlighter/dist/esm/languages/prism/makefile'
import markdown from 'react-syntax-highlighter/dist/esm/languages/prism/markdown'
import markup from 'react-syntax-highlighter/dist/esm/languages/prism/markup'
import python from 'react-syntax-highlighter/dist/esm/languages/prism/python'
import rust from 'react-syntax-highlighter/dist/esm/languages/prism/rust'
import sql from 'react-syntax-highlighter/dist/esm/languages/prism/sql'
import toml from 'react-syntax-highlighter/dist/esm/languages/prism/toml'
import typescript from 'react-syntax-highlighter/dist/esm/languages/prism/typescript'
import yaml from 'react-syntax-highlighter/dist/esm/languages/prism/yaml'
import type { CSSProperties } from 'react'

SyntaxHighlighter.registerLanguage('bash', bash)
SyntaxHighlighter.registerLanguage('c', c)
SyntaxHighlighter.registerLanguage('cpp', cpp)
SyntaxHighlighter.registerLanguage('csharp', csharp)
SyntaxHighlighter.registerLanguage('css', css)
SyntaxHighlighter.registerLanguage('docker', docker)
SyntaxHighlighter.registerLanguage('go', go)
SyntaxHighlighter.registerLanguage('ini', ini)
SyntaxHighlighter.registerLanguage('java', java)
SyntaxHighlighter.registerLanguage('javascript', javascript)
SyntaxHighlighter.registerLanguage('json', json)
SyntaxHighlighter.registerLanguage('makefile', makefile)
SyntaxHighlighter.registerLanguage('markdown', markdown)
SyntaxHighlighter.registerLanguage('markup', markup)
SyntaxHighlighter.registerLanguage('python', python)
SyntaxHighlighter.registerLanguage('rust', rust)
SyntaxHighlighter.registerLanguage('sql', sql)
SyntaxHighlighter.registerLanguage('toml', toml)
SyntaxHighlighter.registerLanguage('typescript', typescript)
SyntaxHighlighter.registerLanguage('yaml', yaml)

const syntaxTheme = {
  'code[class*="language-"]': { color: 'var(--ink)' },
  'pre[class*="language-"]': { color: 'var(--ink)' },
  comment: { color: 'var(--muted)', fontStyle: 'italic' },
  prolog: { color: 'var(--muted)' },
  doctype: { color: 'var(--muted)' },
  cdata: { color: 'var(--muted)' },
  punctuation: { color: 'var(--ink)' },
  property: { color: 'var(--danger)' },
  tag: { color: 'var(--danger)' },
  deleted: { color: 'var(--danger)' },
  boolean: { color: 'var(--warning-strong)' },
  number: { color: 'var(--warning-strong)' },
  constant: { color: 'var(--warning-strong)' },
  symbol: { color: 'var(--warning-strong)' },
  selector: { color: 'var(--success)' },
  'attr-name': { color: 'var(--success)' },
  string: { color: 'var(--success)' },
  char: { color: 'var(--success)' },
  builtin: { color: 'var(--success)' },
  inserted: { color: 'var(--success)' },
  operator: { color: 'var(--accent)' },
  entity: { color: 'var(--accent)' },
  url: { color: 'var(--accent)' },
  atrule: { color: 'var(--accent)' },
  'attr-value': { color: 'var(--success)' },
  keyword: { color: 'var(--accent)' },
  function: { color: 'var(--secondary)' },
  'class-name': { color: 'var(--secondary)' },
  regex: { color: 'var(--warning-strong)' },
  important: { color: 'var(--warning-strong)', fontWeight: 650 },
  variable: { color: 'var(--warning-strong)' },
  bold: { fontWeight: 650 },
  italic: { fontStyle: 'italic' },
} satisfies Record<string, CSSProperties>

type Props = Omit<SyntaxHighlighterProps, 'style'>

/** Highlights source with palette variables inherited from the active theme. */
export default function CodeHighlighter({ children, ...props }: Props) {
  return (
    <SyntaxHighlighter {...props} style={syntaxTheme}>
      {children}
    </SyntaxHighlighter>
  )
}
