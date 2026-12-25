import { brandMark } from '../../lib/brand'
import { CharacterAvatar } from './character-avatar'
import { moodLabels, type Mood } from './roleplay-mood'
import './conversation.css'

type Character = { name: string; portrait?: string; moodPortraits?: Partial<Record<Mood, string>> }

export function Speaker({ character, mood, mode = '剧情解读' }: { character?: Character; mood?: Mood; mode?: string }) {
  const label = mood && moodLabels[mood]
  return <div className="conversation-speaker" data-mood={mood}>
    {character
      ? <CharacterAvatar name={character.name} portrait={character.portrait} size={32}
          variant={mood && character.moodPortraits?.[mood]}/>
      : <img src={brandMark} alt="" width="24" height="24"/>}
    <b>{character?.name ?? 'Folio 时光'}</b>{mode && <small>{mode}</small>}
    {label && <small className="conversation-mood">{label}</small>}
  </div>
}
