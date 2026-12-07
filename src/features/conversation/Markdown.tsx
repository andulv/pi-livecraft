import {
  Component,
  lazy,
  memo,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { codeLanguageForName } from '../../../shared/file-preview.ts'
import { CopyablePre } from './CodeBlock.tsx'
import { parseMarkdownFrontmatter } from './markdown-frontmatter.ts'

const LazyCodeHighlighter = lazy(() => import('./CodeHighlighter'))
const LazyOpenUiSummary = lazy(() => import('./OpenUiSummary'))

/** Keep the original code block usable if the optional renderer cannot load or render. */
class OpenUiBoundary extends Component<{ children: ReactNode; fallback: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

/** The lazily loaded OpenUI card; its `fallback` (usually the source) shows while loading or on failure. */
export function OpenUiCard(props: ComponentProps<typeof LazyOpenUiSummary>) {
  return (
    <OpenUiBoundary key={props.source} fallback={props.fallback}>
      <Suspense fallback={props.fallback}>
        <LazyOpenUiSummary {...props} />
      </Suspense>
    </OpenUiBoundary>
  )
}

/** Defers syntax highlighting until a fenced block approaches the viewport. */
function MarkdownCode({
  children,
  className,
}: {
  children?: ReactNode
  className?: string
}) {
  const ref = useRef<HTMLElement>(null)
  const [isNearViewport, setIsNearViewport] = useState(false)
  const fenceName = /(?:^|\s)language-([^\s]+)/.exec(className ?? '')?.[1]
  const language = fenceName ? codeLanguageForName(fenceName) : null
  const canHighlight = language !== null

  useEffect(() => {
    if (!canHighlight || isNearViewport) return
    const element = ref.current
    if (!element) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setIsNearViewport(true)
      },
      { rootMargin: '800px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [canHighlight, isNearViewport])

  const plainCode = <code className={className} ref={ref}>{children}</code>
  if (!canHighlight || !isNearViewport) return plainCode
  return (
    <Suspense fallback={plainCode}>
      <LazyCodeHighlighter
        className={className}
        CodeTag='span'
        customStyle={{
          background: 'transparent',
          font: 'inherit',
          margin: 0,
          padding: 0,
          whiteSpace: 'inherit',
        }}
        language={language}
        PreTag='code'
        wrapLongLines
      >
        {String(children ?? '')}
      </LazyCodeHighlighter>
    </Suspense>
  )
}

/** Renders conversation Markdown and optionally exposes validated front matter as a table. */
export const Markdown = memo(function Markdown(
  {
    children,
    copyablePre = false,
    onError,
    renderFrontmatter = false,
    renderOpenUi = false,
    streamOpenUi = false,
    submitOpenUi = false,
  }: {
    children: string
    copyablePre?: boolean
    onError?: (cause: unknown) => void
    renderFrontmatter?: boolean
    renderOpenUi?: boolean
    streamOpenUi?: boolean
    submitOpenUi?: boolean
  },
) {
  const frontmatter = renderFrontmatter ? parseMarkdownFrontmatter(children) : null
  const body = frontmatter?.body ?? children

  return (
    <>
      {frontmatter && frontmatter.entries.length > 0 && (
        <table className='tool-call-frontmatter'>
          <thead>
            <tr>
              <th>Property</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            {frontmatter.entries.map(({ key, value }) => (
              <tr key={key}>
                <th scope='row'>{key}</th>
                <td>
                  <code className='tool-call-frontmatter-value'>{value}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <ReactMarkdown
        components={{
          code: ({ children: code, className }) => (
            <MarkdownCode className={className}>{code}</MarkdownCode>
          ),
          pre: ({ children: code, node }) => {
            const fallback = copyablePre
              ? <CopyablePre onError={onError}>{code}</CopyablePre>
              : <pre>{code}</pre>
            const block = node?.children[0]
            if (!renderOpenUi || block?.type !== 'element' || block.tagName !== 'code')
              return fallback
            const classes = block.properties.className
            if (!Array.isArray(classes) || !classes.includes('language-openui')) return fallback
            const text = block.children[0]
            if (text?.type !== 'text') return fallback
            return (
              <OpenUiCard
                fallback={fallback}
                source={text.value}
                streamEnabled={streamOpenUi}
                submitEnabled={submitOpenUi}
              />
            )
          },
        }}
        remarkPlugins={[remarkGfm]}
      >
        {body}
      </ReactMarkdown>
    </>
  )
})
