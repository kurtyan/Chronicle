import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node } from '@tiptap/pm/model'
import { FILE_PATTERN_EVENT, fileReferences, readFilePattern } from '@/lib/localFiles'

function decorate(doc: Node) {
  const items: Decoration[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return
    // Keep inline positions across bold/italic marks. Atoms and existing links break a path.
    let text = ''
    node.forEach(child => {
      text += child.isText && !child.marks.some(mark => mark.type.name === 'link')
        ? child.text : '\n'.repeat(child.nodeSize)
    })
    for (const { from, to, path } of fileReferences(text)) {
      items.push(Decoration.inline(pos + 1 + from, pos + 1 + to, { 'data-local-file': path, role: 'link' }))
    }
    return false
  })
  return DecorationSet.create(doc, items)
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
      props: {
        attributes: { 'data-file-links': 'true' },
        decorations(state) { return this.getState(state)?.decorations },
      },
      view(editorView) {
        const refresh = () => editorView.dispatch(editorView.state.tr.setMeta('filePattern', true))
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
