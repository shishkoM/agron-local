package main

import (
 "crypto/sha256"
 "encoding/hex"
 "encoding/json"
 "fmt"
 "io"
 "net/http"
 "os"
 "os/exec"
 "path/filepath"
 "runtime"
 "strings"
 "time"
)

const appVersion = "0.1.6"
const releaseAPI = "https://api.github.com/repos/shishkoM/agron-local/releases/latest"
type release struct {
 Tag string `json:"tag_name"`
 Assets []struct { Name string `json:"name"`; URL string `json:"browser_download_url"` } `json:"assets"`
}
func newer(tag string) bool {
 var a,b,c,x,y,z int
 if _,e:=fmt.Sscanf(strings.TrimPrefix(tag,"v"),"%d.%d.%d",&a,&b,&c);e!=nil{return false}
 fmt.Sscanf(appVersion,"%d.%d.%d",&x,&y,&z)
 return a>x || a==x&&(b>y||b==y&&c>z)
}
func (l *local) update(w http.ResponseWriter,r *http.Request) {
 w.Header().Set("Content-Type","application/json")
 if r.Header.Get("X-Index")!="agron-v10" {http.Error(w,"forbidden",403);return}
 client:=&http.Client{Timeout:90*time.Second}
 resp,err:=client.Get(releaseAPI)
 if err!=nil {http.Error(w,"offline",503);return}
 defer resp.Body.Close()
 var rel release
 if resp.StatusCode!=200||json.NewDecoder(io.LimitReader(resp.Body,2<<20)).Decode(&rel)!=nil {http.Error(w,"release",503);return}
 if !newer(rel.Tag){json.NewEncoder(w).Encode(map[string]any{"available":false});return}
 if r.Method=="GET" {json.NewEncoder(w).Encode(map[string]any{"available":true,"version":rel.Tag});return}
 if runtime.GOOS!="windows"{http.Error(w,"windows only",400);return}
 base:="https://github.com/shishkoM/agron-local/releases/download/"+rel.Tag+"/"
 var exe, sums string
 for _,a:=range rel.Assets {if a.Name=="Agron-Portable.exe"&&a.URL==base+a.Name{exe=a.URL};if a.Name=="SHA256SUMS.txt"&&a.URL==base+a.Name{sums=a.URL}}
 if exe==""||sums=="" {http.Error(w,"missing assets",409);return}
 get:=func(url string)([]byte,error){p,e:=client.Get(url);if e!=nil{return nil,e};defer p.Body.Close();if p.StatusCode!=200{return nil,fmt.Errorf("download")};return io.ReadAll(io.LimitReader(p.Body,100<<20))}
 manifest,e:=get(sums);if e!=nil{http.Error(w,"checksum",503);return}
 expected:=""
 for _,line:=range strings.Split(string(manifest),"\n"){f:=strings.Fields(line);if len(f)==2&&f[1]=="Agron-Portable.exe"{expected=f[0]}}
 data,e:=get(exe);if e!=nil||expected==""{http.Error(w,"download",503);return}
 sum:=sha256.Sum256(data);if !strings.EqualFold(hex.EncodeToString(sum[:]),expected){http.Error(w,"checksum mismatch",409);return}
 self,e:=os.Executable();if e!=nil{http.Error(w,"path",500);return}
 dir,e:=os.MkdirTemp(filepath.Dir(self),".agron-update-");if e!=nil{http.Error(w,"write permission",500);return}
 next:=filepath.Join(dir,"new.exe")
 if os.WriteFile(next,data,0600)!=nil{_ = os.RemoveAll(dir);http.Error(w,"write",500);return}
 // A separate process waits for this executable to exit, then replaces it.
 // Paths are passed through environment variables, never interpolated into script.
 script:=`$ErrorActionPreference='Stop'
Wait-Process -Id ([int]$env:AGRON_PID) -ErrorAction SilentlyContinue
$backup=$env:AGRON_SELF+'.previous'
try {
 if(Test-Path $backup){Remove-Item -LiteralPath $backup -Force}
 Move-Item -LiteralPath $env:AGRON_SELF -Destination $backup
 try {Move-Item -LiteralPath $env:AGRON_NEW -Destination $env:AGRON_SELF}
 catch {Move-Item -LiteralPath $backup -Destination $env:AGRON_SELF;throw}
 $newProcess=Start-Process -FilePath $env:AGRON_SELF -PassThru
 Start-Sleep -Seconds 10
 $newProcess.Refresh()
 if($newProcess.HasExited){
   Remove-Item -LiteralPath $env:AGRON_SELF -Force -ErrorAction SilentlyContinue
   if(Test-Path $backup){
     Move-Item -LiteralPath $backup -Destination $env:AGRON_SELF
     Start-Process -FilePath $env:AGRON_SELF | Out-Null
   }
 } else {
   Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
 }
} catch {
 if((Test-Path $backup) -and -not (Test-Path $env:AGRON_SELF)){
   Move-Item -LiteralPath $backup -Destination $env:AGRON_SELF -ErrorAction SilentlyContinue
 }
 Add-Type -AssemblyName PresentationFramework
 [System.Windows.MessageBox]::Show($_.Exception.Message,'Agron update failed') | Out-Null
} finally {
 Remove-Item -LiteralPath (Split-Path -Parent $env:AGRON_NEW) -Recurse -Force -ErrorAction SilentlyContinue
}
`
 cmd:=exec.Command("powershell.exe","-NoProfile","-NonInteractive","-Command",script)
 cmd.Env=append(os.Environ(),fmt.Sprintf("AGRON_PID=%d",os.Getpid()),"AGRON_SELF="+self,"AGRON_NEW="+next)
 if cmd.Start()!=nil{_ = os.RemoveAll(dir);http.Error(w,"start updater",500);return}
 json.NewEncoder(w).Encode(map[string]any{"restart":true})
 go func(){time.Sleep(500*time.Millisecond);os.Exit(0)}()
}
