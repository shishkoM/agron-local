const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const data=f=>fs.readFileSync(path.join(root,'node_modules',f)).toString('base64');
const web=list=>list.split(' ').map(name=>read('web/'+name)).join('\n');
const digits=path.join(root,'dist/digits.wasm');
fs.mkdirSync(path.dirname(digits),{recursive:true});
require('node:child_process').execFileSync(process.execPath,
  [path.join(root,'node_modules/wabt/bin/wat2wasm'),'web/digits.wat','-o',digits],{cwd:root});
const modules='loader local-worker disk archive file-stream common speed hebrew-scan codec relations free-index parallel fast-index people columns order convert search'.split(' ');
const work=require('esbuild').buildSync({
  stdin:{contents:web(modules.map(x=>x+'.js').join(' ')),sourcefile:'worker.js',resolveDir:root},
  bundle:true,platform:'browser',format:'iife',target:'es2021',minify:true,write:false,
  define:{DIGITSB64:JSON.stringify(fs.readFileSync(digits).toString('base64')),WASMB64:JSON.stringify(data('wa-sqlite/dist/wa-sqlite.wasm')),'import.meta.url':'"file:///"'}
}).outputFiles[0].text;
const licenses=['@fontsource-variable/assistant','wa-sqlite','@e965/xlsx','fflate','papaparse']
  .map(name=>name+'\n'+read('node_modules/'+name+'/LICENSE'))
  .concat(fs.readdirSync(path.join(root,'licenses')).sort().map(name=>name+'\n'+read('licenses/'+name)));
const replacements={
  style:web('style.css table.css desktop.css convert.css'),
  app:web('app.js sources-ui.js transfer-ui.js filter-ui.js people-ui.js table-ui.js order-ui.js columns-ui.js links-ui.js fast-ui.js convert-ui.js settings-ui.js auto-ui.js'),
  common:web('common.js'),art:web('art.svg'),work,licenses:licenses.join('\n').replaceAll('--','- -')
};
for(const lang of ['latin','hebrew'])replacements[lang]=data('@fontsource-variable/assistant/files/assistant-'+lang+'-wght-normal.woff2');
let page=web('shell.html');
for(const [key,content] of Object.entries(replacements))page=page.split('@@'+key+'@@').join(content);
if(/@@[a-z]+@@/i.test(page)||page.match(/<\/script>/gi)?.length!==2)throw Error('Incomplete bundle');
fs.writeFileSync(path.join(root,'desktop/agron-local.html'),page);
