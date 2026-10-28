import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyWorkspaceFilePreview } from '../shared/file-preview.ts'

test('classifies the file pane preview kind by extension', () => {
  assert.equal(classifyWorkspaceFilePreview('docs/architecture.reladraw'), 'diagram')
  assert.equal(classifyWorkspaceFilePreview('README.md'), 'markdown')
  assert.equal(classifyWorkspaceFilePreview('a/notes.markdown'), 'markdown')
  assert.equal(classifyWorkspaceFilePreview('index.html'), 'html')
  assert.equal(classifyWorkspaceFilePreview('icon.svg'), 'svg')
  assert.equal(classifyWorkspaceFilePreview('photo.PNG'), 'image')
  assert.equal(classifyWorkspaceFilePreview('manual.pdf'), 'pdf')
  assert.equal(classifyWorkspaceFilePreview('data.json'), 'text')
  assert.equal(classifyWorkspaceFilePreview('noextension'), 'text')
})
