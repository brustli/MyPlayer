using System;
using System.IO;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;

// Operations use opened file handles so another process cannot replace, write or
// delete the source during a move/copy. Rename never requests replacement.
public static class MyPlayerFileOperation {
  [StructLayout(LayoutKind.Sequential)] struct FileInformation {
    public uint attributes; public System.Runtime.InteropServices.ComTypes.FILETIME creation,access,write;
    public uint volume,sizeHigh,sizeLow,links,indexHigh,indexLow;
  }
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string name,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out FileInformation info);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle handle,int kind,IntPtr data,uint size);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileTime(SafeFileHandle handle,IntPtr creation,IntPtr access,ref System.Runtime.InteropServices.ComTypes.FILETIME write);
  public class Proof { public string identity; public string stamp; public long size; }
  public class Result { public Proof proof; public string hash; }
  public static Action<string,string,string,long> Report;
  static void Phase(string stage,string identity,string hash,long done) { if(Report!=null)Report(stage,identity,hash,done); }
  static void Error() { throw new Win32Exception(Marshal.GetLastWin32Error()); }
  static SafeFileHandle Open(string file,bool writable,bool deletion,bool create) {
    SafeFileHandle handle=CreateFile(file,0x80000000u|(writable?0x40000000u:0u)|(deletion?0x10000u:0u),create?0u:1u,IntPtr.Zero,create?1u:3u,0x08000000u,IntPtr.Zero);
    if(handle.IsInvalid){handle.Dispose();Error();}return handle;
  }
  static FileInformation Information(SafeFileHandle handle) { FileInformation info;if(!GetFileInformationByHandle(handle,out info))Error();if((info.attributes&0x410u)!=0)throw new IOException("链接或目录不能作为原文件操作目标");return info; }
  static long Ticks(System.Runtime.InteropServices.ComTypes.FILETIME time) { return ((long)(uint)time.dwHighDateTime<<32)|(uint)time.dwLowDateTime; }
  static Proof GetProof(SafeFileHandle handle) { FileInformation info;if(!GetFileInformationByHandle(handle,out info))Error();long size=((long)info.sizeHigh<<32)|info.sizeLow;
    return new Proof {identity=info.volume+":"+info.indexHigh+":"+info.indexLow+":"+Ticks(info.creation),stamp=size+":"+Ticks(info.write),size=size}; }
  static void Check(SafeFileHandle handle,string identity,string stamp) { Proof actual=GetProof(handle);if(actual.identity!=identity||actual.stamp!=stamp)throw new IOException("原文件身份或内容时间已变化，请重新预览"); }
  public static Proof Probe(string file) { using(SafeFileHandle handle=Open(file,false,true,false)){Information(handle);return GetProof(handle);} }
  static SafeFileHandle Directory(string file,string identity) {
    SafeFileHandle handle=CreateFile(file,0x80u,3u,IntPtr.Zero,3u,0x02200000u,IntPtr.Zero);
    if(handle.IsInvalid){handle.Dispose();Error();}FileInformation info;if(!GetFileInformationByHandle(handle,out info)){handle.Dispose();Error();}
    if((info.attributes&0x10u)==0||(info.attributes&0x400u)!=0){handle.Dispose();throw new IOException("目标目录已被替换为链接或文件");}
    if(!String.IsNullOrEmpty(identity)&&GetProof(handle).identity!=identity){handle.Dispose();throw new IOException("目标目录或磁盘身份已变化，请重新预览");}return handle;
  }
  public static Proof ProbeDirectory(string file){using(SafeFileHandle handle=Directory(file,null))return GetProof(handle);}
  static void Rename(SafeFileHandle handle,string target) {
    byte[] name=System.Text.Encoding.Unicode.GetBytes(Path.GetFullPath(target));int offset=IntPtr.Size==8?20:12;int size=offset+name.Length+2;
    IntPtr buffer=Marshal.AllocHGlobal(size);try { for(int i=0;i<size;i++)Marshal.WriteByte(buffer,i,0);
      Marshal.WriteInt32(buffer,IntPtr.Size==8?16:8,name.Length);Marshal.Copy(name,0,IntPtr.Add(buffer,offset),name.Length);
      if(!SetFileInformationByHandle(handle,3,buffer,(uint)size))Error();
    } finally {Marshal.FreeHGlobal(buffer);}
  }
  static void Delete(SafeFileHandle handle) { IntPtr buffer=Marshal.AllocHGlobal(1);try {Marshal.WriteByte(buffer,1);if(!SetFileInformationByHandle(handle,4,buffer,1))Error();}finally{Marshal.FreeHGlobal(buffer);} }
  static string Hash(FileStream stream) {stream.Position=0;using(SHA256 hash=SHA256.Create())return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant();}
  public static Result Inspect(string file) {using(SafeFileHandle handle=Open(file,false,false,false))using(FileStream stream=new FileStream(handle,FileAccess.Read))return new Result {proof=GetProof(handle),hash=Hash(stream)};}
  public static Result Move(string source,string target,string identity,string stamp,string parentIdentity) {
    using(SafeFileHandle parent=Directory(Path.GetDirectoryName(target),parentIdentity))
    using(SafeFileHandle handle=Open(source,false,true,false)) {Information(handle);Check(handle,identity,stamp);Phase("moving",identity,null,0);Rename(handle,target);
      Proof proof=GetProof(handle);Phase("moved",proof.identity,null,proof.size);return new Result {proof=proof};}
  }
  public static Result CopyCommit(string source,string target,string temporary,string identity,string stamp,string parentIdentity) {
    using(SafeFileHandle parent=Directory(Path.GetDirectoryName(target),parentIdentity))
    using(SafeFileHandle sourceHandle=Open(source,false,false,false))using(FileStream input=new FileStream(sourceHandle,FileAccess.Read,1048576,false)) {
      Check(sourceHandle,identity,stamp);FileInformation original=Information(sourceHandle);
      using(SafeFileHandle targetHandle=Open(temporary,true,true,true))using(FileStream output=new FileStream(targetHandle,FileAccess.ReadWrite,1048576,false))using(SHA256 hash=SHA256.Create()) {
        Proof proof=GetProof(targetHandle);Phase("copying",proof.identity,null,0);byte[] buffer=new byte[1048576];long copied=0,last=0;int count;
        while((count=input.Read(buffer,0,buffer.Length))>0) {output.Write(buffer,0,count);hash.TransformBlock(buffer,0,count,null,0);copied+=count;
          if(copied-last>=8*1048576){Phase("copying",proof.identity,null,copied);last=copied;}}
        hash.TransformFinalBlock(new byte[0],0,0);string digest=BitConverter.ToString(hash.Hash).Replace("-","").ToLowerInvariant();output.Flush(true);
        if(Hash(output)!=digest)throw new IOException("目标完整内容校验失败，源文件保留");Check(sourceHandle,identity,stamp);
        if(!SetFileTime(targetHandle,IntPtr.Zero,IntPtr.Zero,ref original.write))Error();proof=GetProof(targetHandle);
        Phase("verified",proof.identity,digest,copied);Rename(targetHandle,target);Phase("copied",proof.identity,digest,copied);
        return new Result {proof=proof,hash=digest};
      }
    }
  }
  public static Result FinishMove(string source,string target,string identity,string stamp,string targetIdentity,string digest) {
    using(SafeFileHandle sourceHandle=Open(source,false,true,false))using(FileStream input=new FileStream(sourceHandle,FileAccess.Read))
    using(SafeFileHandle targetHandle=Open(target,false,false,false))using(FileStream output=new FileStream(targetHandle,FileAccess.Read)) {
      Check(sourceHandle,identity,stamp);Proof proof=GetProof(targetHandle);if(proof.identity!=targetIdentity||Hash(input)!=digest||Hash(output)!=digest)throw new IOException("两侧完整内容或目标身份已变化，源文件保留");
      Phase("deleting-source",targetIdentity,digest,proof.size);Delete(sourceHandle);Phase("source-removed",targetIdentity,digest,proof.size);return new Result {proof=proof,hash=digest};
    }
  }
}
