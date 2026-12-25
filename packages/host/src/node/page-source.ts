/** Bounded read-only primitive for the Page source witness. No cache, writer
 * or arbitrary path. A returned etag hashes exactly the bytes returned; it is
 * not an authorization or a durable CAS guarantee. */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { httpError } from '../core/http.ts';
import { PAGE_SOURCE_MAX_BYTES, type PageSourceRead } from '../core/link/services.ts';

const changed=()=>httpError('conflict','The Page source changed while it was read.',{status:409});
const tooLarge=()=>httpError('too_large','The Page source exceeds the preview limit.',{status:413});
type Stat=Awaited<ReturnType<typeof lstat>>;
const sameId=(a:Stat,b:Stat)=>a.dev===b.dev&&a.ino===b.ino;
const sameFile=(a:Stat,b:Stat)=>a.isFile()&&b.isFile()&&a.nlink===1&&b.nlink===1&&sameId(a,b)&&
  a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;

export async function readBoundedPageSource(rootDir:string):Promise<PageSourceRead|null>{
  let rootBefore:Stat,root:string,before:Stat,file:string;
  try {
    rootBefore=await lstat(rootDir);
    if(!rootBefore.isDirectory()||rootBefore.isSymbolicLink())return null;
    root=await realpath(rootDir);
    file=join(root,'index.html');
    before=await lstat(file);
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1)return null;
  } catch(error){
    if(['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))return null;
    throw error;
  }
  if(!Number.isSafeInteger(before.size)||before.size<0||before.size>PAGE_SOURCE_MAX_BYTES)throw tooLarge();
  // Bound the allocation using the opened descriptor, not stale path metadata.
  // NONBLOCK prevents opening a FIFO in a path swap; NOFOLLOW where supported.
  const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try {
    const opened=await handle.stat();
    if(!sameFile(before,opened))throw changed();
    const limit=opened.size+1;
    const buffer=Buffer.alloc(limit);
    let read=0;
    while(read<limit){
      const n=(await handle.read(buffer,read,limit-read,read)).bytesRead;
      if(!Number.isSafeInteger(n)||n<0||n>limit-read)throw changed();
      if(n===0)break;
      read+=n;
    }
    if(read>PAGE_SOURCE_MAX_BYTES)throw tooLarge();
    if(read!==opened.size)throw changed();
    const after=await handle.stat();
    const named=await lstat(file);
    const rootAfter=await lstat(rootDir);
    if(!sameFile(opened,after)||!sameFile(after,named)||!rootAfter.isDirectory()||
      rootAfter.isSymbolicLink()||!sameId(rootBefore,rootAfter))throw changed();
    const bytes=buffer.subarray(0,read);
    return {bytes,etag:createHash('sha256').update(bytes).digest('hex')};
  } finally { await handle.close(); }
}
