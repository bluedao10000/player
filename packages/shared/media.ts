// Immutable scene order within the 1998 TV pilot batch, episodes 1 and 2.
export const bebopArt = [
  {
    title: '药瓶赴约',
    episode: 1,
    brief:
      '提华纳小行星殖民地的旧街角，斯派克单手拎着密封的红色药瓶，正走向约定的交易地点。低垂的遮阳棚在赭色墙上切出一道硬影，他走在阴影里，瓶身先碰到了午后的光。',
  },
  {
    title: '宠物店开箱',
    episode: 2,
    brief:
      '火星唐人街的宠物店里，打开的手提箱占住柜台一角。黄白相间的短腿威尔士柯基刚从箱沿探头，迎上斯派克俯身看来的目光。两张脸之间只隔一截箱沿，斯派克的惊讶比戒备快了一拍。',
  },
  {
    title: '街头遛狗',
    episode: 2,
    brief:
      '火星唐人街街口，斯派克牵着戴追踪项圈的黄白柯基当诱饵。脚下朝前，眼睛却扫向街角；斜牵的绳子把他和狗连在一起，两道轮廓映上路面。',
  },
] as const

export const casinoArt = {
  title: '赌桌上的筹码',
  episode: 3,
  brief:
    '《星际牛仔》1998 TV 版的太空赌场。两枚外形相近的筹码并排搁在翠绿桌毡上，一枚牵涉秘密交易；只呈现筹码外观。斯派克的目光落在两者之间。暖金灯光照亮桌面，远处窗口泛着冷紫色。筹码表面以纯色纹样区分明暗，无文字或标志。',
} as const
export const mediaAssetPattern =
  /^(?:(?:mio|bebop|bebop-portrait|bebop-e3|cfg-[1-9][0-9]*)-[1-9]-r[12](?:\.png|-crop[01]\.jpg)|bebop-reference-v1\.png)$/
