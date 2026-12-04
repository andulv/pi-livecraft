import { Renderer } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui/genui-lib'
import '@openuidev/react-ui/styles/index.css'
import type { ReactNode } from 'react'
import { isOpenUiSummary } from './openui-summary.ts'

/** Lazy chunk: ordinary conversations need neither the stock components nor their stylesheet. */
export default function OpenUiSummary(
  { source, fallback }: { source: string; fallback: ReactNode },
) {
  if (!isOpenUiSummary(source)) return fallback
  return (
    <div className='openui-summary'>
      <Renderer
        response={source}
        library={openuiLibrary}
        isStreaming={false}
        publishObservability={false}
      />
    </div>
  )
}
