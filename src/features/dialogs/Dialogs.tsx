import { useState } from 'react'
import type { JsonObject } from '../../../shared/types.ts'
import { sendPiCommand } from '../../api.ts'
import type { UiDialog } from './dialog-protocol.ts'

/** Displays generic Pi interface requests and returns the action chosen by the user. */
export function ExtensionDialog(
  { dialog, onClose, onError }: {
    dialog: UiDialog
    onClose: () => void
    onError: (cause: unknown) => void
  },
) {
  const request = dialog.request
  const [value, setValue] = useState(typeof request.prefill === 'string' ? request.prefill : '')

  /** Sends the RPC response then closes the dialog after backend confirmation. */
  async function respond(fields: JsonObject): Promise<void> {
    try {
      await sendPiCommand(dialog.sessionId, {
        type: 'extension_ui_response',
        id: request.id,
        ...fields,
      })
      onClose()
    } catch (cause) {
      onError(cause)
    }
  }

  return (
    <div className='modal-backdrop' role='presentation'>
      <section aria-modal='true' className='modal' role='dialog'>
        <h2>{String(request.title ?? 'Pi needs your attention')}</h2>
        {typeof request.message === 'string' && <p>{request.message}</p>}
        {request.method === 'select' && Array.isArray(request.options) && (
          <div className='option-list'>
            {request
              .options
              .map((option) => (
                <button
                  key={String(option)}
                  onClick={() => void respond({ value: option })}
                  type='button'
                >
                  {String(option)}
                </button>
              ))}
          </div>
        )}
        {(request.method === 'input' || request.method === 'editor') && (
          <textarea
            autoFocus
            value={value}
            onChange={(event) => setValue(event.target.value)}
            rows={request
                .method === 'editor'
              ? 8
              : 2}
          />
        )}
        <div className='modal-actions'>
          {request.method === 'confirm' && (
            <>
              <button
                className='primary'
                onClick={() => void respond({ confirmed: true })}
                type='button'
              >
                Confirm
              </button>
              <button onClick={() => void respond({ confirmed: false })} type='button'>
                Decline
              </button>
            </>
          )}
          {(request.method === 'input' || request.method === 'editor') && (
            <button
              className='primary'
              onClick={() => void respond({ value })}
              type='button'
            >
              Submit
            </button>
          )}
          <button onClick={() => void respond({ cancelled: true })} type='button'>Cancel</button>
        </div>
      </section>
    </div>
  )
}
