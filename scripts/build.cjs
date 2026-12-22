require('./bundle.cjs');
const path=require('node:path'),fs=require('node:fs'),{execFileSync}=require('node:child_process');
const cwd=path.resolve(__dirname,'../desktop'),dist=path.resolve(cwd,'../dist');
fs.mkdirSync(dist,{recursive:true});

const run=(args,env={})=>execFileSync('go',args,{cwd,stdio:'inherit',env:{...process.env,...env}});
function build(name,resource,flags=''){
  const exe=path.join(dist,name+'.exe');
  run(['tool','go-winres','make','--arch','amd64','--in',resource]);
  run(['build','-buildvcs=false','-trimpath','-ldflags=-H windowsgui -s -w'+flags,'-o',exe,'.'],
    {CGO_ENABLED:'0',GOOS:'windows',GOARCH:'amd64'});
  console.log(exe);
}
const original='winres/winres.json',temp='winres/converter-'+process.pid+'.json';
const manifest=JSON.parse(fs.readFileSync(path.join(cwd,original),'utf8'));
manifest.RT_MANIFEST['#1']['0409'].identity.name='AgronLocal.Converter';
Object.assign(manifest.RT_VERSION['#1']['0000'].info['0409'],{
  OriginalFilename:'Agron-Index-Converter.exe',InternalName:'AgronIndexConverter',FileDescription:'אגרון • המרת אינדקסים'
});
fs.writeFileSync(path.join(cwd,temp),JSON.stringify(manifest),{flag:'wx'});
try{build('Agron-Index-Converter',temp,' -X main.mode=convert')}
finally{fs.unlinkSync(path.join(cwd,temp))}
build('Agron-Portable',original);
