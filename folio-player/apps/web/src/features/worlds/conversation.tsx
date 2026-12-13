import { brandMark } from '../../lib/brand'
import './conversation.css'

export function Speaker({ name = 'Folio 时光', mode = '剧情解读' }: { name?: string; mode?: string }) {
  return <div className="conversation-speaker">
    <img src={brandMark} alt="" width="24" height="24"/>
    <b>{name}</b>{mode && <small>{mode}</small>}
  </div>
}
