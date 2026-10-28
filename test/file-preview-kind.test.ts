import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyWorkspaceFilePreview,
  codeLanguageFor,
  codeLanguageForName,
  hasRenderedPreview,
  isRawMediaPreviewKind,
} from '../shared/file-preview.ts'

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
  assert.equal(classifyWorkspaceFilePreview('data.json'), 'code')
  assert.equal(classifyWorkspaceFilePreview('data.csv'), 'csv')
  assert.equal(classifyWorkspaceFilePreview('src/App.tsx'), 'code')
  assert.equal(classifyWorkspaceFilePreview('notes.txt'), 'text')
  assert.equal(classifyWorkspaceFilePreview('noextension'), 'text')
})

test('maps file extensions and Markdown fence names through one language table', () => {
  assert.equal(codeLanguageFor('src/App.tsx'), 'typescript')
  assert.equal(codeLanguageFor('index.HTML'), 'markup')
  assert.equal(codeLanguageFor('feed.xml'), 'markup')
  assert.equal(codeLanguageFor('icon.svg'), 'markup')
  assert.equal(classifyWorkspaceFilePreview('feed.xml'), 'code')
  assert.equal(codeLanguageFor('notes.txt'), null)
  assert.equal(codeLanguageForName('sh'), 'bash')
  assert.equal(codeLanguageForName('TypeScript'), 'typescript')
  assert.equal(codeLanguageForName('kotlin'), null)
})

test('reaches build files without an extension through their whole name', () => {
  assert.equal(classifyWorkspaceFilePreview('Dockerfile'), 'code')
  assert.equal(codeLanguageFor('Dockerfile'), 'docker')
  assert.equal(codeLanguageFor('Makefile'), 'makefile')
  assert.equal(codeLanguageFor('.editorconfig'), 'ini')
  assert.equal(codeLanguageFor('config.TOML'), 'toml')
  assert.equal(codeLanguageFor('deploy.yaml'), 'yaml')
})

test('keeps rendered previews apart from source-only and media kinds', () => {
  for (const kind of ['markdown', 'html', 'svg', 'diagram', 'csv'] as const) {
    assert.equal(hasRenderedPreview(kind), true)
  }
  for (const kind of ['code', 'text', 'image', 'pdf', 'audio', 'video'] as const) {
    assert.equal(hasRenderedPreview(kind), false)
  }
})

test('serves only blob media kinds through the raw route', () => {
  for (const kind of ['image', 'pdf', 'audio', 'video'] as const) {
    assert.equal(isRawMediaPreviewKind(kind), true)
  }
  for (const kind of ['markdown', 'html', 'svg', 'diagram', 'csv', 'code', 'text'] as const) {
    assert.equal(isRawMediaPreviewKind(kind), false)
  }
})
