/** Original vector artwork for the offline demo. No network or reference-image access. */
export const demoPoster = `
<main>
  <svg viewBox="0 0 1080 1440" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <defs>
      <pattern id="ink" width="12" height="12" patternUnits="userSpaceOnUse">
        <circle cx="3" cy="3" r="2.4" fill="#752320" opacity=".32"/>
      </pattern>
      <g id="eye">
        <path fill="#fff5d0" d="M-194 -72Q-69 -107 170 -25Q105 108 -47 76Q-141 62 -194 -72"/>
        <circle cx="15" cy="-8" r="85" fill="#143331"/>
        <circle cx="15" cy="-6" r="66" fill="#4fa483"/>
        <path fill="#f2db59" d="M-39 1Q10 73 76 -1Q57 73 4 60Z"/>
        <ellipse cx="17" cy="-12" rx="27" ry="53" fill="#121c26"/>
        <circle cx="-23" cy="-25" r="16" fill="#fff7da"/>
        <path fill="#172329" d="M-227 -124L-131 -99Q-12 -104 193 -11Q19 -51 -135 -53L-108 16Q-152 10 -182 -52L-236 -77L-190 -78Z"/>
        <path fill="none" stroke="#18232a" stroke-width="9" d="M-111 49Q-63 92 13 78"/>
      </g>
      <g id="slice">
        <path d="M-125 20L-85 -53Q5 -79 140 -6L111 51Q28 79 -125 20Z" fill="#df4438" stroke="#14282a" stroke-width="10"/>
        <path fill="#ff8d69" d="M-118 17L-85 -46Q-4 -68 129 -5Q9 33 -118 17Z"/>
        <path d="M-54 -49L-82 20M0 -40L-30 24M52 -24L23 20M94 -16L80 6" stroke="#ffdeae" stroke-width="9"/>
      </g>
    </defs>
    <rect width="1080" height="1440" fill="#e44c39"/>
    <circle cx="815" cy="199" r="368" fill="#fba74e"/>
    <rect width="1080" height="1440" fill="url(#ink)"/>
    <g transform="rotate(-9 540 690)">
      <path fill="#18242a" d="M-100 434H1210V920H-100Z"/>
      <path fill="#f9cf96" d="M-100 469H1210V883H-100Z"/>
      <path fill="#ea8a66" d="M-80 472H1250V610L530 559L-80 618Z"/>
      <path fill="url(#ink)" d="M-80 769H1120V886H-80Z"/>
      <use href="#eye" transform="translate(294 703)"/>
      <use href="#eye" transform="translate(805 703) scale(-1 1)"/>
      <path fill="#13292d" d="M-90 451H295L127 724L132 536L21 884H-90ZM325 448H714L600 601L610 523L475 683L480 553L359 634L418 506ZM732 452H1200V899H1022L986 543L933 711L905 537L823 615Z"/>
      <path fill="#286356" d="M20 477H179L69 645L96 508ZM420 467H605L514 539L553 481ZM928 469H1070L1001 589L1004 497Z"/>
      <path fill="none" stroke="#5a3a37" stroke-width="16" stroke-linecap="round" stroke-dasharray="1 33" d="M192 811L302 833M793 822L910 802"/>
    </g>
    <g transform="translate(609 1165) rotate(-7)">
      <ellipse rx="466" ry="176" cy="29" fill="#1a2028"/>
      <ellipse rx="473" ry="162" fill="#fff3c9" stroke="#16222a" stroke-width="13"/>
      <ellipse rx="430" ry="140" fill="none" stroke="#15636b" stroke-width="18" stroke-dasharray="33 9"/>
      <ellipse rx="357" ry="105" fill="#81bcb0" stroke="#164351" stroke-width="9"/>
      <path fill="#165749" d="M-204 -7L-353 -102L-214 -74L-248 -149L-141 -84L-144 -169L-5 -53L91 -158L91 -91L228 -153L155 -44L329 -72L233 22Z"/>
      <use href="#slice" transform="translate(-137 -18) rotate(-9)"/>
      <use href="#slice" transform="translate(22 18)"/>
      <use href="#slice" transform="translate(124 -161) rotate(19)"/>
      <path fill="#16222a" d="M93 -145L550 -334L579 -304L102 -130ZM137 -116L553 -246L582 -212L149 -100Z"/>
    </g>
    <path d="M54 421Q465 345 931 366L760 398L871 407L98 463Z" fill="#ffedaa"/>
  </svg>
  <header>FOLIO 时光 <span>第 11 集　/　演示样张</span></header>
  <h1>这顿饭不对劲</h1>
  <strong>谁先<br>动筷？</strong>
</main>`;

export const demoPosterCss = `
  main{position:relative;height:100%;background:#e44c39}svg{position:absolute;inset:0}
  header{position:relative;display:flex;justify-content:space-between;padding:60px 60px 0;
    font:bold 34px sans-serif;letter-spacing:3px;color:#14282a}
  header span{font-size:27px}
  h1,strong{font:900 149px/1.1 "Noto Serif CJK SC","Songti SC",serif;color:#fff3cd;
    text-shadow:8px 10px #17242a;-webkit-text-stroke:5px #17242a;white-space:nowrap}
  h1{position:absolute;top:156px;left:56px;letter-spacing:3px;margin:0;transform:rotate(-5deg) skew(-9deg)}
  strong{position:absolute;bottom:168px;left:38px;background:#ffdf69;color:#17242a;padding:28px 18px 36px 40px;
    font-size:86px;border-radius:54%;border:10px solid;box-shadow:9px 12px #17242a;
    transform:rotate(-13deg);text-shadow:none;-webkit-text-stroke:2px}
`;
