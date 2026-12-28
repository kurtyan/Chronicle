import { Extension } from '@tiptap/core'
import { Plugin, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Mark, Node } from '@tiptap/pm/model'
import { FILE_PATTERN_EVENT, fileReferences, isFilenameAutolink, readFilePattern } from '@/lib/localFiles'

function linkMark(node: Node) {
  return node.marks.find(mark => mark.type.name === 'link')
}

function filenameAutolink(mark: Mark | undefined, text: string) {
  return !!mark && isFilenameAutolink(String(mark.attrs.href || ''), text)
}

function decorate(doc: Node) {
  const items: Decoration[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return
    // Keep inline positions across bold/italic marks. Atoms and existing links break a path.
    // Filename autolinks such as http://AGENTS.md are treated as plain text so the full path can match.
    let text = ''
    node.forEach(child => {
      const mark = child.isText ? linkMark(child) : undefined
      text += child.isText && (!mark || filenameAutolink(mark, child.text || ''))
        ? child.text : '\n'.repeat(child.nodeSize)
    })
    for (const { from, to, path } of fileReferences(text)) {
      items.push(Decoration.inline(pos + 1 + from, pos + 1 + to, { 'data-local-file': path, role: 'link' }))
    }
    return false
  })
  return DecorationSet.create(doc, items)
}

function stripFilenameAutolinks(doc: Node, tr: Transaction, linkType: Mark['type'] | undefined) {
  if (!linkType) return false
  let changed = false
  doc.descendants((node, pos) => {
    if (!node.isText) return
    const mark = linkMark(node)
    if (!filenameAutolink(mark, node.text || '')) return
    tr.removeMark(pos, pos + node.nodeSize, linkType)
    changed = true
  })
  return changed
}

// Decorations stay out of persisted HTML/JSON, clipboard text and undo history.
export const LocalFileLinks = Extension.create({
  name: 'localFileLinks',
  addProseMirrorPlugins() {
    return [new Plugin<{ pattern: string; decorations: DecorationSet }>({
      state: {
        init: (_, state) => ({ pattern: readFilePattern(), decorations: decorate(state.doc) }),
        apply: (tr, value, _, state) => {
          const pattern = readFilePattern()
          if (tr.docChanged || pattern !== value.pattern || tr.getMeta('filePattern')) {
            return { pattern, decorations: decorate(state.doc) }
          }
          return value
        },
      },
      appendTransaction(transactions, _oldState, newState) {
        if (!transactions.some(transaction => transaction.docChanged)) return
        const tr = newState.tr
        if (!stripFilenameAutolinks(newState.doc, tr, newState.schema.marks.link)) return
        return tr.setMeta('preventAutolink', true).setMeta('addToHistory', false)
      },
      props: {
        attributes: { 'data-file-links': 'true' },
        decorations(state) { return this.getState(state)?.decorations },
      },
      view(editorView) {
        const refresh = () => editorView.dispatch(editorView.state.tr.setMeta('filePattern', true))
        const strip = () => {
          const tr = editorView.state.tr
          if (!stripFilenameAutolinks(editorView.state.doc, tr, editorView.state.schema.marks.link)) return
          editorView.dispatch(tr.setMeta('preventAutolink', true).setMeta('addToHistory', false))
        }
        queueMicrotask(strip)
        window.addEventListener('storage', refresh)
        window.addEventListener(FILE_PATTERN_EVENT, refresh)
        return {
          destroy() {
            window.removeEventListener('storage', refresh)
            window.removeEventListener(FILE_PATTERN_EVENT, refresh)
          },
        }
      },
    })]
  },
})
