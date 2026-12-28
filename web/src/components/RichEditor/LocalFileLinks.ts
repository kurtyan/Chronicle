import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node } from '@tiptap/pm/model'
import { fileReferences } from '@/lib/localFiles'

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
    return [new Plugin<DecorationSet>({
      state: {
        init: (_, state) => decorate(state.doc),
        apply: (tr, value) => tr.docChanged ? decorate(tr.doc) : value,
      },
      props: {
        attributes: { 'data-file-links': 'true' },
        decorations(state) { return this.getState(state) },
      },
    })]
  },
})
