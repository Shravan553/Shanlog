// Build the rich-text writing surface and report plain text plus HTML to App.
import { useRef, useState } from 'react'
import type { Editor } from '@tiptap/core'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Color } from '@tiptap/extension-color'
import { FontFamily } from '@tiptap/extension-font-family'
import { Highlight } from '@tiptap/extension-highlight'
import { TextStyle } from '@tiptap/extension-text-style'
import {
  Bold,
  Heading2,
  Highlighter,
  Italic,
  List,
  ListOrdered,
  Underline as UnderlineIcon,
} from 'lucide-react'

// Register the marks and nodes supported by Shanlog's editor toolbar.
const richTextExtensions = [
  StarterKit,
  TextStyle,
  Color,
  FontFamily,
  Highlight.configure({ multicolor: true }),
]

export default function RichTextEditor({
  initialContent,
  ariaLabel,
  onChange,
}: {
  initialContent: string
  ariaLabel: string
  onChange: (text: string, html: string) => void
}) {
  const editor = useEditor({
    extensions: richTextExtensions,
    content: initialContent,
    editorProps: {
      attributes: {
        class: 'book-paper-content',
        spellcheck: 'true',
        autocorrect: 'on',
        autocapitalize: 'sentences',
        'aria-label': ariaLabel,
      },
    },
    onCreate: ({ editor: currentEditor }) => onChange(currentEditor.getText({ blockSeparator: '\n' }), currentEditor.getHTML()),
    onUpdate: ({ editor: currentEditor }) => onChange(currentEditor.getText({ blockSeparator: '\n' }), currentEditor.getHTML()),
  })

  return (
    <>
      <RichTextToolbar editor={editor} />
      <EditorContent editor={editor} />
    </>
  )
}

// Render saved TipTap content read-only so formatting and highlights are preserved.
export function RichTextViewer({ content, ariaLabel }: { content: string; ariaLabel: string }) {
  const editor = useEditor({
    extensions: richTextExtensions,
    content,
    editable: false,
    editorProps: {
      attributes: {
        class: 'book-paper-content record-reader-rich-content',
        'aria-label': ariaLabel,
        'aria-readonly': 'true',
      },
    },
  })

  return <EditorContent editor={editor} />
}

// Keep formatting controls in one toolbar and apply each action to the editor.
function RichTextToolbar({ editor }: { editor: Editor | null }) {
  const [fontFamily, setFontFamily] = useState('')
  const [highlightColor, setHighlightColor] = useState('#fff0a8')
  const selectionBeforeToolbar = useRef<{ from: number; to: number } | null>(null)
  const currentEditor = editor
  if (!currentEditor) return <div className="rich-text-toolbar rich-text-toolbar-loading" aria-label="Formatting toolbar" />

  function rememberEditorSelection() {
    if (!currentEditor) return
    selectionBeforeToolbar.current = {
      from: currentEditor.state.selection.from,
      to: currentEditor.state.selection.to,
    }
  }

  function applyHighlight() {
    if (!currentEditor) return
    const chain = currentEditor.chain().focus()
    if (selectionBeforeToolbar.current) {
      chain.setTextSelection(selectionBeforeToolbar.current)
    }
    chain.toggleHighlight({ color: highlightColor }).run()
    selectionBeforeToolbar.current = null
  }

  function clearSelectedText() {
    if (!currentEditor) return
    const selection = selectionBeforeToolbar.current
    if (!selection || selection.from === selection.to) return

    currentEditor.chain()
      .focus()
      .setTextSelection(selection)
      .deleteSelection()
      .run()
    selectionBeforeToolbar.current = null
  }

  return (
    <div className="rich-text-toolbar" role="toolbar" aria-label="Writing tools" onMouseDown={rememberEditorSelection} onFocusCapture={rememberEditorSelection}>
      <button className={`format-button${editor.isActive('bold') ? ' format-active' : ''}`} type="button" aria-label="Bold" aria-pressed={editor.isActive('bold')} title="Bold" onClick={() => editor.chain().focus().toggleBold().run()}><Bold size={16} /></button>
      <button className={`format-button${editor.isActive('italic') ? ' format-active' : ''}`} type="button" aria-label="Italic" aria-pressed={editor.isActive('italic')} title="Italic" onClick={() => editor.chain().focus().toggleItalic().run()}><Italic size={16} /></button>
      <button className={`format-button${editor.isActive('underline') ? ' format-active' : ''}`} type="button" aria-label="Underline" aria-pressed={editor.isActive('underline')} title="Underline" onClick={() => editor.chain().focus().toggleUnderline().run()}><UnderlineIcon size={16} /></button>
      <span className="format-divider" />
      <button className={`format-button${editor.isActive('heading', { level: 2 }) ? ' format-active' : ''}`} type="button" aria-label="Heading" aria-pressed={editor.isActive('heading', { level: 2 })} title="Heading" onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 size={16} /></button>
      <button className={`format-button${editor.isActive('bulletList') ? ' format-active' : ''}`} type="button" aria-label="Bulleted list" aria-pressed={editor.isActive('bulletList')} title="Bulleted list" onClick={() => editor.chain().focus().toggleBulletList().run()}><List size={16} /></button>
      <button className={`format-button${editor.isActive('orderedList') ? ' format-active' : ''}`} type="button" aria-label="Numbered list" aria-pressed={editor.isActive('orderedList')} title="Numbered list" onClick={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered size={16} /></button>
      <label className="font-family-picker"><span className="sr-only">Font family</span><select value={fontFamily} onChange={(event) => {
        const selectedFont = event.target.value
        setFontFamily(selectedFont)
        const chain = editor.chain().focus()
        if (selectedFont) chain.setFontFamily(selectedFont).run()
        else chain.unsetFontFamily().run()
      }}>
        <option value="">Font</option>
        <option value="Georgia">Book serif</option>
        <option value="Arial">Sans serif</option>
        <option value="Courier New">Typewriter</option>
        <option value="Verdana">Rounded</option>
      </select></label>
      <label className="color-picker" title="Text color"><span className="sr-only">Text color</span><input type="color" aria-label="Text color" defaultValue="#384438" onChange={(event) => editor.chain().focus().setColor(event.target.value).run()} /></label>
      <label className="highlight-color-picker" title="Highlight color"><Highlighter size={15} /><select aria-label="Highlight color" value={highlightColor} onChange={(event) => {
        const selectedColor = event.target.value
        setHighlightColor(selectedColor)
        if (selectionBeforeToolbar.current) {
          currentEditor.chain().setTextSelection(selectionBeforeToolbar.current).setHighlight({ color: selectedColor }).run()
          selectionBeforeToolbar.current = null
        }
      }}>
        <option value="#fff0a8">Yellow highlight</option>
        <option value="#cfe9bd">Green highlight</option>
        <option value="#cfe5fb">Blue highlight</option>
        <option value="#f6cedb">Pink highlight</option>
      </select></label>
      <button className={`format-button${editor.isActive('highlight') ? ' format-active' : ''}`} type="button" aria-label="Apply highlight" aria-pressed={editor.isActive('highlight')} title="Apply highlight" onMouseDown={(event) => { event.preventDefault(); rememberEditorSelection() }} onClick={applyHighlight}><Highlighter size={16} /></button>
      <button className="format-clear-button" type="button" aria-label="Clear selected text" onMouseDown={(event) => { event.preventDefault(); rememberEditorSelection() }} onClick={clearSelectedText}>Clear</button>
    </div>
  )
}
