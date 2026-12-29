import StarterKit from '@tiptap/starter-kit'
import Underline from '@tiptap/extension-underline'
import Image from '@tiptap/extension-image'
import Link from '@tiptap/extension-link'
import { ContinuousOrderedList } from './continuousOrderedList.js'
import { TabIndentList } from './tabIndentList.js'
import { StatusMark } from './statusMark'
import { StatusBreak } from './statusBreak'

export function editorExtensions() {
  return [
    StarterKit.configure({ link: false, underline: false, heading: { levels: [1, 2, 3] } }),
    Underline,
    Image.configure({ inline: false }),
    Link.configure({ openOnClick: false }),
    StatusMark,
    StatusBreak,
    TabIndentList,
    ContinuousOrderedList,
  ]
}
