// Optional authoring dependencies are installed outside the application workspace.
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright')
const docs = path.resolve(__dirname, '..')
const views = [
  ['product', '产品架构', 'diagrams/product.mmd'],
  ['features', '功能地图', 'diagrams/features.mmd'],
  ['business', '知识库构建流程', 'diagrams/business.mmd'],
  ['technology', '技术架构', 'architecture.mmd'],
  ['deployment', '部署架构', 'diagrams/deployment.mmd'],
  ['media-platform', '目标图片架构', 'diagrams/media-platform.mmd'],
  ['target-deployment', '目标部署', 'diagrams/target-deployment.mmd'],
]

async function build() {
  const browser = await chromium.launch(process.env.CHROME_CHANNEL ? {channel:process.env.CHROME_CHANNEL} : {})
  try {
    const page = await browser.newPage({viewport:{width:1280,height:960},deviceScaleFactor:1.5})
    await page.setContent('<meta charset="utf-8"><style>body{margin:0;background:#fafbf7}</style>')
    const library = require.resolve('mermaid/package.json')
    await page.addScriptTag({path:path.join(path.dirname(library),'dist/mermaid.min.js')})
    await page.evaluate(() => mermaid.initialize({
      startOnLoad:false,theme:'base',deterministicIds:true,deterministicIDSeed:'player',
      flowchart:{htmlLabels:false,useMaxWidth:false,curve:'linear',nodeSpacing:28,rankSpacing:37},
      themeVariables:{fontFamily:'Arial, PingFang SC, Microsoft YaHei, sans-serif',fontSize:'16px',
        primaryColor:'#eaf3ed',primaryTextColor:'#183d39',primaryBorderColor:'#488071',lineColor:'#56756f',
        clusterBkg:'#f6f7f3',clusterBorder:'#a9bbb2',edgeLabelBackground:'#fafbf7'},
    }))
    const extraViews = new Map([
      ['backlog', ['backlog','待开发功能','diagrams/backlog.mmd']],
      ['delivery', ['delivery-2026-11','2026-11 交付','diagrams/delivery-2026-11.mmd']],
      ['product-progress', ['product-progress','产品进度','diagrams/product-progress.mmd']],
      ['production-ops', ['production-ops','生产运维架构','diagrams/production-ops.mmd']],
      ['production-ops-release', ['production-ops-release','生产内容发布流程','diagrams/production-ops-release.mmd']],
    ])
    const single = extraViews.get(process.argv[2])
    const architecture = process.argv.includes('--architecture')
    const check = process.argv.includes('--check')
    const architectureViews = views.filter(([key]) => ['product', 'technology', 'deployment'].includes(key))
    const selected = architecture ? architectureViews : check ? [...views, ...extraViews.values()] : single ? [single] : views
    if (check && !architecture) {
      const registered = new Set(selected.map(([, , source]) => source))
      for (const file of fs.readdirSync(__dirname)) {
        if (file.endsWith('.mmd') && !registered.has('diagrams/'+file)) throw new Error('Unregistered diagram: '+file)
      }
    }
    const atlas=[]
    for (const [key,title,source] of selected) {
      const code=fs.readFileSync(path.join(docs,source),'utf8')
      const nodes=Object.create(null)
      for(const [,id,detail,file] of code.matchAll(/^%% (\w+) \| (.+?) \| (.+)$/gm)) {
        if(Object.hasOwn(nodes,id)) throw new Error(source+': duplicate annotation: '+id)
        if(!file.startsWith('https://') && !fs.existsSync(path.resolve(docs,'..',file))) throw new Error(source+': missing source: '+file)
        nodes[id]={detail,file}
      }
      const svg=await page.evaluate(async({key,code,nodes})=>{
        const {svg}=await mermaid.render('atlas-'+key,code)
        const template=document.createElement('template')
        template.innerHTML=svg
        for(const node of template.content.querySelectorAll('.node')){
          const id=/flowchart-(.+)-\d+$/.exec(node.id)?.[1]
          if(!id || !nodes[id]) throw Error('Missing node annotation: '+node.id)
          node.setAttribute('data-node',id)
        }
        if(template.content.querySelectorAll('[data-node]').length!==Object.keys(nodes).length) throw Error('Unused annotation')
        return new XMLSerializer().serializeToString(template.content.querySelector('svg'))
      },{key,code,nodes})
      if(check) continue
      fs.writeFileSync(path.join(__dirname,key+'.svg'),svg)
      if(single||key==='product'||key==='business'||key==='features'){
        await page.evaluate(svg=>{document.body.innerHTML=svg},svg)
        await page.locator('svg').screenshot({path:path.join(__dirname,key+'.png')})
      }
      atlas.push({key,title,source,nodes,svg})
    }
    if (check || single) return
    const template=fs.readFileSync(path.join(__dirname,'atlas.template.html'),'utf8')
    const payload=JSON.stringify(atlas).replaceAll('<','\\u003c')
    fs.writeFileSync(path.join(docs,'architecture.html'),template.replace('/* ATLAS_DATA */ []',()=>payload))
  } finally {await browser.close()}
}
build().catch(error=>{console.error(error);process.exitCode=1})
