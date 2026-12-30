require('./bundle.cjs');
const path=require('node:path'),fs=require('node:fs'),{execFileSync}=require('node:child_process');
const cwd=path.resolve(__dirname,'../desktop'),dist=path.resolve(cwd,'../dist');
fs.mkdirSync(dist,{recursive:true});
const exe=path.join(dist,'Agron-Portable.exe');
const run=(args,env={})=>execFileSync('go',args,{cwd,stdio:'inherit',env:{...process.env,...env}});
run(['tool','go-winres','make','--arch','amd64']);
run(['build','-buildvcs=false','-trimpath','-ldflags=-H windowsgui -s -w','-o',exe,'.'],{CGO_ENABLED:'0',GOOS:'windows',GOARCH:'amd64'});
console.log(exe);
