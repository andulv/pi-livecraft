import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyWorkspaceFilePreview, isRawMediaPreviewKind } from '../shared/file-preview.ts'

test('classifies the file pane preview kind by extension', () => {
  assert.equal(classifyWorkspaceFilePreview('docs/architecture.reladraw'), 'diagram')
  assert.equal(classifyWorkspaceFilePreview('README.md'), 'markdown')
  assert.equal(classifyWorkspaceFilePreview('a/notes.markdown'), 'markdown')
  assert.equal(classifyWorkspaceFilePreview('index.html'), 'html')
  assert.equal(classifyWorkspaceFilePreview('icon.svg'), 'svg')
  assert.equal(classifyWorkspaceFilePreview('photo.PNG'), 'image')
  assert.equal(classifyWorkspaceFilePreview('manual.pdf'), 'pdf')
  assert.equal(classifyWorkspaceFilePreview('screenshot.BMP'), 'image')
  assert.equal(classifyWorkspaceFilePreview('favicon.ico'), 'image')
  assert.equal(classifyWorkspaceFilePreview('voice.OPUS'), 'audio')
  assert.equal(classifyWorkspaceFilePreview('audio/track.flac'), 'audio')
  assert.equal(classifyWorkspaceFilePreview('clip.mp4'), 'video')
  assert.equal(classifyWorkspaceFilePreview('screen-recording.webm'), 'video')
  assert.equal(classifyWorkspaceFilePreview('data.json'), 'text')
  assert.equal(classifyWorkspaceFilePreview('noextension'), 'text')
})

test('serves only blob media kinds through the raw route', () => {
  for (const kind of ['image', 'pdf', 'audio', 'video'] as const) {
    assert.equal(isRawMediaPreviewKind(kind), true)
  }
  for (const kind of ['markdown', 'html', 'svg', 'diagram', 'text'] as const) {
    assert.equal(isRawMediaPreviewKind(kind), false)
  }
})
