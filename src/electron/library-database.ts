import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { LibrarySnapshot, OpenedFile, PlaybackEvent, PlaybackSession, QueueState } from '../shared/types';
import type { FileInfo } from './file-info';
import { pathKey, inside } from './file-info';

type Row = Record<string, any>;
export class LibraryDatabase {
  readonly db: DatabaseSync;
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
    const version = Number(this.db.prepare('PRAGMA user_version').get()!.user_version);
    if (version > 5) throw new Error('视频库来自更高版本，请使用兼容版本打开');
    if (!version) this.db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE sources(
        id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, path_key TEXT NOT NULL UNIQUE,
        volume TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'unverified', scan_status TEXT NOT NULL DEFAULT 'idle',
        scanned INTEGER NOT NULL DEFAULT 0, last_scan TEXT, error TEXT);
      CREATE TABLE videos(
        id TEXT PRIMARY KEY, path TEXT NOT NULL, path_key TEXT UNIQUE, name TEXT NOT NULL,
        source_id TEXT REFERENCES sources(id), relative_path TEXT NOT NULL DEFAULT '',
        added_at TEXT NOT NULL, size INTEGER NOT NULL, modified_ms REAL NOT NULL,
        identity TEXT, fingerprint TEXT, revision INTEGER NOT NULL DEFAULT 1,
        availability TEXT NOT NULL DEFAULT 'unverified', seen_run TEXT,
        duration REAL NOT NULL DEFAULT 0, width INTEGER NOT NULL DEFAULT 0, height INTEGER NOT NULL DEFAULT 0,
        media_status TEXT NOT NULL DEFAULT 'pending', media_error TEXT);
      CREATE INDEX videos_source ON videos(source_id);
      CREATE INDEX videos_identity ON videos(identity);
      CREATE TABLE playback_records(
        video_id TEXT PRIMARY KEY REFERENCES videos(id), position REAL NOT NULL DEFAULT 0,
        duration REAL NOT NULL DEFAULT 0, outcome TEXT NOT NULL DEFAULT 'unfinished',
        valid INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE path_history(
        id INTEGER PRIMARY KEY, video_id TEXT NOT NULL REFERENCES videos(id), old_path TEXT NOT NULL,
        new_path TEXT NOT NULL, changed_at TEXT NOT NULL, reason TEXT NOT NULL);
      CREATE TABLE assets(
        id TEXT PRIMARY KEY, video_id TEXT NOT NULL REFERENCES videos(id), revision INTEGER NOT NULL,
        filename TEXT NOT NULL, sample_time REAL NOT NULL, parameters INTEGER NOT NULL DEFAULT 1,
        protected INTEGER NOT NULL DEFAULT 0, UNIQUE(video_id,revision));
      CREATE TABLE scan_runs(
        id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id), started_at TEXT NOT NULL,
        finished_at TEXT, status TEXT NOT NULL, scanned INTEGER NOT NULL DEFAULT 0, error TEXT);
      PRAGMA user_version=1; COMMIT;`);
    if (version < 2) this.db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE queue_items(
        id TEXT PRIMARY KEY, video_id TEXT NOT NULL REFERENCES videos(id), position INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', completed_revision INTEGER, added_at TEXT NOT NULL);
      CREATE INDEX queue_order ON queue_items(position);
      CREATE TABLE queue_state(
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL DEFAULT 0,
        anchor_id TEXT, next_id TEXT);
      INSERT INTO queue_state(singleton) VALUES(1);
      CREATE TABLE play_sessions(
        id TEXT PRIMARY KEY, video_id TEXT NOT NULL REFERENCES videos(id), revision INTEGER NOT NULL,
        queue_item_id TEXT, name TEXT NOT NULL, path TEXT NOT NULL, mode TEXT NOT NULL,
        requested_position REAL NOT NULL, position REAL NOT NULL, duration REAL NOT NULL,
        status TEXT NOT NULL, started_at TEXT NOT NULL, updated_at TEXT NOT NULL, finished_at TEXT, error TEXT);
      CREATE INDEX sessions_started ON play_sessions(started_at DESC);
      PRAGMA user_version=2; COMMIT;`);
    if (version < 3) this.db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE preview_assets(id TEXT PRIMARY KEY,video_id TEXT NOT NULL REFERENCES videos(id),revision INTEGER NOT NULL,
        kind TEXT NOT NULL,requested_time REAL NOT NULL,sample_time REAL NOT NULL,duration REAL NOT NULL DEFAULT 0,
        filename TEXT NOT NULL UNIQUE,size INTEGER NOT NULL,parameters INTEGER NOT NULL DEFAULT 1,
        protected INTEGER NOT NULL DEFAULT 0,last_used TEXT NOT NULL,available INTEGER NOT NULL DEFAULT 1,
        UNIQUE(video_id,revision,kind,requested_time,parameters));
      CREATE TABLE cover_choices(video_id TEXT NOT NULL REFERENCES videos(id),revision INTEGER NOT NULL,
        asset_id TEXT NOT NULL REFERENCES preview_assets(id),PRIMARY KEY(video_id,revision));
      ALTER TABLE assets ADD COLUMN size INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE assets ADD COLUMN last_used TEXT;
      PRAGMA user_version=3; COMMIT;`);
    if(version<4)this.db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE tags(id TEXT PRIMARY KEY,name TEXT NOT NULL,name_key TEXT NOT NULL UNIQUE);
      CREATE TABLE video_tags(video_id TEXT NOT NULL REFERENCES videos(id),tag_id TEXT NOT NULL REFERENCES tags(id),PRIMARY KEY(video_id,tag_id));
      CREATE TABLE video_organization(video_id TEXT PRIMARY KEY REFERENCES videos(id),favorite INTEGER NOT NULL DEFAULT 0,candidate INTEGER NOT NULL DEFAULT 0);
      ALTER TABLE sources ADD COLUMN volume_guid TEXT;
      ALTER TABLE sources ADD COLUMN volume_relative TEXT;
      PRAGMA user_version=4;COMMIT;`);
    if(version<5)this.db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE videos ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE videos ADD COLUMN archive_reason TEXT;
      CREATE TABLE exclusions(video_id TEXT PRIMARY KEY REFERENCES videos(id),identity TEXT NOT NULL,path_key TEXT NOT NULL,
        fingerprint TEXT NOT NULL,size INTEGER NOT NULL,reason TEXT NOT NULL,created TEXT NOT NULL);
      CREATE TABLE file_operations(id TEXT PRIMARY KEY,kind TEXT NOT NULL,status TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL);
      CREATE TABLE file_operation_items(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL REFERENCES file_operations(id),video_id TEXT NOT NULL REFERENCES videos(id),
        source TEXT NOT NULL,target TEXT,stage TEXT NOT NULL,status TEXT NOT NULL,error TEXT,done INTEGER NOT NULL DEFAULT 0,total INTEGER NOT NULL,
        payload TEXT NOT NULL);
      CREATE INDEX operation_batch ON file_operation_items(batch_id);
      PRAGMA user_version=5;COMMIT;`);
    this.db.exec(`UPDATE file_operation_items SET status='review',error='上次操作中断，请核对两侧文件后恢复' WHERE status IN ('running','pending');
      UPDATE file_operations SET status='review' WHERE status='running';`);
    // An interrupted enumeration is never allowed to infer missing files.
    this.db.exec(`UPDATE scan_runs SET status='interrupted' WHERE status='running';
      UPDATE sources SET scan_status='cancelled', error='上次扫描中断，可刷新继续'
      WHERE scan_status IN ('scanning','queued');
      UPDATE sources SET status='unverified';
      UPDATE videos SET media_status='pending' WHERE media_status='processing';`);
    this.db.exec(`UPDATE play_sessions SET status='interrupted',finished_at=updated_at,
      error='上次运行未正常结束，保留最近记录' WHERE status IN ('loading','playing','paused');`);
  }
  transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = action(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  migrate(files: OpenedFile[]): void {
    if (this.db.prepare("SELECT value FROM metadata WHERE key='p0-import'").get()) return;
    this.transaction(() => {
      for (const file of files) {
        if (!/^[a-zA-Z0-9-]{1,100}$/.test(file.id) || !path.isAbsolute(file.path) || !Number.isFinite(file.size)) continue;
        this.db.prepare(`INSERT OR IGNORE INTO videos(id,path,path_key,name,added_at,size,modified_ms,duration)
          VALUES(?,?,?,?,?,?,?,?)`).run(file.id, file.path, pathKey(file.path), file.name, file.openedAt, file.size, file.modifiedMs, file.duration);
        if (this.raw(file.id)) this.db.prepare(`INSERT OR IGNORE INTO playback_records(video_id,position,duration,outcome)
          VALUES(?,?,?,?)`).run(file.id, file.position, file.duration, file.outcome);
      }
      this.db.prepare("INSERT INTO metadata VALUES('p0-import',?)").run(new Date().toISOString());
    });
  }
  raw(id: string): Row | undefined { return this.db.prepare('SELECT * FROM videos WHERE id=?').get(id); }
  atPath(file: string): Row | undefined { return this.db.prepare('SELECT * FROM videos WHERE path_key=?').get(pathKey(file)); }
  identityCandidates(identity: string): Row[] { return this.db.prepare('SELECT * FROM videos WHERE identity=?').all(identity); }
  source(id: string): Row {
    const row = this.db.prepare('SELECT * FROM sources WHERE id=?').get(id);
    if (!row) throw new Error('未找到这个来源'); return row;
  }
  addSource(file: string, volume: string): string {
    const previous = this.db.prepare('SELECT id FROM sources WHERE path_key=?').get(pathKey(file));
    if (previous) return String(previous.id);
    const id = randomUUID();
    this.db.prepare('INSERT INTO sources(id,name,path,path_key,volume) VALUES(?,?,?,?,?)')
      .run(id, path.basename(file) || file, file, pathKey(file), volume);
    return id;
  }
  upsert(info: FileInfo, sourceId: string | null, matchedId: string | null, run: string | null, addedAt: string): string {
    return this.transaction(() => {
      let row = matchedId ? this.raw(matchedId) : undefined;
      const occupied = this.atPath(info.path);
      if (occupied && occupied.id !== row?.id) {
        this.db.prepare("UPDATE videos SET path_key=NULL, availability='missing' WHERE id=?").run(occupied.id);
      }
      if (!row) {
        const id = randomUUID(), relative = sourceId ? path.relative(String(this.source(sourceId).path), info.path) : '';
        this.db.prepare(`INSERT INTO videos(id,path,path_key,name,source_id,relative_path,added_at,size,modified_ms,identity,fingerprint,availability,seen_run)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,'available',?)`).run(id,info.path,info.key,info.name,sourceId,relative,addedAt,info.size,info.modifiedMs,info.identity,info.fingerprint,run);
        this.db.prepare('INSERT INTO playback_records(video_id) VALUES(?)').run(id); return id;
      }
      const changed = row.size !== info.size || Math.abs(row.modified_ms - info.modifiedMs) > 0.01
        || (row.fingerprint !== null && row.fingerprint !== info.fingerprint);
      const owner = row.source_id && inside(String(this.source(row.source_id).path),info.path) ? row.source_id : sourceId;
      const relative = owner ? path.relative(String(this.source(owner).path), info.path) : '';
      if (row.path !== info.path) this.db.prepare(`INSERT INTO path_history(video_id,old_path,new_path,changed_at,reason)
        VALUES(?,?,?,?,?)`).run(row.id,row.path,info.path,new Date().toISOString(),'verified-file-identity');
      if(row.archived)this.db.prepare('DELETE FROM exclusions WHERE video_id=?').run(row.id);
      this.db.prepare(`UPDATE videos SET path=?,path_key=?,name=?,source_id=?,relative_path=?,size=?,modified_ms=?,identity=?,fingerprint=?,
        availability='available',archived=0,archive_reason=NULL,seen_run=CASE WHEN ? IS NOT NULL THEN ? ELSE seen_run END,
        revision=revision+?,media_status=CASE WHEN ? THEN 'pending' ELSE media_status END,
        media_error=CASE WHEN ? THEN NULL ELSE media_error END,
        duration=CASE WHEN ? THEN 0 ELSE duration END,width=CASE WHEN ? THEN 0 ELSE width END,height=CASE WHEN ? THEN 0 ELSE height END
        WHERE id=?`).run(info.path,info.key,info.name,owner,relative,info.size,info.modifiedMs,info.identity,info.fingerprint,
          owner === sourceId ? run : null,run,changed ? 1 : 0,changed ? 1 : 0,changed ? 1 : 0,changed ? 1 : 0,changed ? 1 : 0,changed ? 1 : 0,row.id);
      if (changed) {
        this.db.prepare('UPDATE playback_records SET valid=0 WHERE video_id=?').run(row.id);
        this.db.prepare("UPDATE queue_items SET state='pending',completed_revision=NULL WHERE video_id=?").run(row.id);
        this.db.prepare('UPDATE queue_state SET revision=revision+1').run();
      }
      return String(row.id);
    });
  }
  progress(file: OpenedFile, position: number, duration: number, outcome: OpenedFile['outcome']): void {
    if (!Number.isFinite(position) || position < 0 || (position < 0.5 && outcome !== 'ended')) return;
    const row = this.raw(file.id);
    if (!row || row.revision !== file.revision || row.size !== file.size || Math.abs(row.modified_ms - file.modifiedMs) > 0.01) return;
    this.db.prepare(`UPDATE playback_records SET position=?,duration=?,outcome=?,valid=1,revision=? WHERE video_id=?`)
      .run(position,Number.isFinite(duration) && duration > 0 ? duration : row.duration,outcome,row.revision,file.id);
  }
  snapshot(media: LibrarySnapshot['media']): LibrarySnapshot {
    const tagMap=new Map<string,{id:string;name:string}[]>();
    for(const row of this.db.prepare('SELECT vt.video_id,t.id,t.name FROM video_tags vt JOIN tags t ON t.id=vt.tag_id ORDER BY t.name').all()){
      const values=tagMap.get(String(row.video_id))??[];values.push({id:String(row.id),name:String(row.name)});tagMap.set(String(row.video_id),values);
    }
    const files: OpenedFile[] = this.db.prepare(`SELECT v.*,p.position,p.outcome,p.valid,o.favorite,o.candidate,
      p.duration AS saved_duration,s.status AS source_status,a.filename AS cover,u.id AS chosen_cover,u.sample_time AS chosen_time
      FROM videos v LEFT JOIN playback_records p ON p.video_id=v.id LEFT JOIN sources s ON s.id=v.source_id
      LEFT JOIN assets a ON a.video_id=v.id AND a.revision=v.revision
      LEFT JOIN cover_choices c ON c.video_id=v.id AND c.revision=v.revision LEFT JOIN preview_assets u ON u.id=c.asset_id AND u.available=1
      LEFT JOIN video_organization o ON o.video_id=v.id
      ORDER BY v.added_at DESC,v.name COLLATE NOCASE`).all().map(row => ({
        id: String(row.id), path: String(row.path), name: String(row.name), size: Number(row.size), modifiedMs: Number(row.modified_ms),
        openedAt: String(row.added_at), position: Number(row.position ?? 0), duration: Number(row.duration || (row.valid ? row.saved_duration : 0) || 0),
        outcome: row.outcome as OpenedFile['outcome'], sourceId: row.source_id as string | null, relativePath: String(row.relative_path),
        revision: Number(row.revision), progressValid: Boolean(row.valid), mediaStatus: row.media_status as OpenedFile['mediaStatus'],
        mediaError: row.media_error as string | null, width: Number(row.width), height: Number(row.height),
        availability: row.source_status === 'offline' ? 'offline' : row.source_status === 'error' || row.source_status === 'unverified' ? 'unverified' : row.availability as OpenedFile['availability'],
        coverUrl: row.chosen_cover ? `myplayer://asset/${row.chosen_cover}` : row.cover ? `myplayer://cover/${row.id}/${row.revision}` : null,
        customCoverTime: row.chosen_cover ? Number(row.chosen_time) : null,
        favorite:Boolean(row.favorite),candidate:Boolean(row.candidate),tags:tagMap.get(String(row.id))??[],
        archived:Boolean(row.archived),archiveReason:row.archive_reason as OpenedFile['archiveReason'],
      }));
    const sources = this.db.prepare(`SELECT s.*,(SELECT count(*) FROM videos v WHERE v.source_id=s.id) AS video_count FROM sources s ORDER BY name`).all().map(row => ({
      id: String(row.id), name: String(row.name), path: String(row.path), status: row.status as LibrarySnapshot['sources'][number]['status'],
      scanStatus: row.scan_status as LibrarySnapshot['sources'][number]['scanStatus'], scanned: Number(row.scanned), videoCount: Number(row.video_count),
      lastScan: row.last_scan as string | null, error: row.error as string | null,
    }));
    return { files, sources, media, queue: this.queue(), sessions: this.sessions(),tags:this.tags(),monitoring:false,operations:this.operations(), cache: {
      imageBytes: 0,clipBytes: 0,protectedBytes: 0,coverBytes: 0,imageLimit: 512*1048576,clipLimit: 2048*1048576,active: null,queued: 0 } };
  }
  operations():LibrarySnapshot['operations']{
    return this.db.prepare("SELECT * FROM file_operations WHERE status IN ('review','running') OR id IN (SELECT id FROM file_operations ORDER BY created DESC LIMIT 30) ORDER BY created DESC").all().map(row=>({id:String(row.id),kind:row.kind as import('../shared/types').FileAction,
      status:String(row.status),created:String(row.created),updated:String(row.updated),items:this.db.prepare('SELECT * FROM file_operation_items WHERE batch_id=? ORDER BY rowid').all(row.id).map(item=>({
        id:String(item.id),videoId:String(item.video_id),from:String(item.source),to:item.target as string|null,stage:String(item.stage),status:item.status as import('../shared/types').FileOperationItem['status'],error:item.error as string|null,done:Number(item.done),total:Number(item.total)}))}));
  }
  excluded(info:FileInfo,matched:string|null):string|null{
    if(!info.identity||!matched)return null;const row=this.db.prepare('SELECT * FROM exclusions WHERE identity=? AND video_id=?').get(info.identity,matched);if(!row)return null;
    if(row.reason==='trashed')return null;
    this.db.prepare('UPDATE exclusions SET path_key=? WHERE video_id=?').run(info.key,row.video_id);
    this.db.prepare('UPDATE videos SET path=?,path_key=?,name=? WHERE id=? AND archived=1').run(info.path,info.key,info.name,row.video_id);return String(row.video_id);
  }
  tags():{id:string;name:string;count:number}[]{return this.db.prepare('SELECT t.*,(SELECT count(*) FROM video_tags vt WHERE vt.tag_id=t.id) AS n FROM tags t ORDER BY t.name').all().map(row=>({id:String(row.id),name:String(row.name),count:Number(row.n)}));}
  private validVideos(ids:string[]):string[]{
    if(!Array.isArray(ids)||!ids.length||ids.length>2000||ids.some(id=>typeof id!=='string'||!this.raw(id)))throw new Error('选中的视频已变化，请重新选择');return [...new Set(ids)];
  }
  organize(ids:string[],field:'favorite'|'candidate',value:boolean):void{
    if(!['favorite','candidate'].includes(field)||typeof value!=='boolean')throw new Error('无效分类操作');
    const targets=this.validVideos(ids);this.transaction(()=>{for(const id of targets){
      this.db.prepare('INSERT OR IGNORE INTO video_organization(video_id) VALUES(?)').run(id);
      this.db.prepare(`UPDATE video_organization SET ${field}=? WHERE video_id=?`).run(Number(value),id);
    }});
  }
  tagVideos(ids:string[],input:string,add:boolean):void{
    const targets=this.validVideos(ids),name=typeof input==='string'?input.normalize('NFKC').trim():'';
    if(!name||name.length>40||/[\x00-\x1f\x7f]/.test(name)||typeof add!=='boolean')throw new Error('标签需为 1–40 个可显示字符');
    const key=name.toLocaleLowerCase('en-US');this.transaction(()=>{
      let tag=this.db.prepare('SELECT * FROM tags WHERE name_key=?').get(key);
      if(!tag&&add){this.db.prepare('INSERT INTO tags VALUES(?,?,?)').run(randomUUID(),name,key);tag=this.db.prepare('SELECT * FROM tags WHERE name_key=?').get(key);}
      if(!tag)return;for(const id of targets)this.db.prepare(add?'INSERT OR IGNORE INTO video_tags VALUES(?,?)':'DELETE FROM video_tags WHERE video_id=? AND tag_id=?').run(id,tag.id);
    });
  }
  queue(): QueueState {
    const state = this.db.prepare('SELECT * FROM queue_state WHERE singleton=1').get()!;
    const items = this.db.prepare(`SELECT q.*,v.availability,v.archived,s.status AS source_status FROM queue_items q
      JOIN videos v ON v.id=q.video_id LEFT JOIN sources s ON s.id=v.source_id ORDER BY q.position`).all().map(row => ({
      id: String(row.id), videoId: String(row.video_id), order: Number(row.position), state: row.state as 'pending' | 'completed',
      availability: (row.archived ? 'missing' : row.source_status === 'offline' ? 'offline' : row.source_status === 'error' || row.source_status === 'unverified'
        ? 'unverified' : row.availability) as OpenedFile['availability'],
    }));
    return { revision: Number(state.revision), anchorItemId: state.anchor_id as string | null, nextItemId: state.next_id as string | null, items };
  }
  queueItem(id: string): Row {
    const row = this.db.prepare('SELECT * FROM queue_items WHERE id=?').get(id);
    if (!row) throw new Error('队列条目已被移除'); return row;
  }
  private orderQueue(ids: string[]): void {
    const update = this.db.prepare('UPDATE queue_items SET position=? WHERE id=?');
    ids.forEach((id, index) => update.run(index,id));
  }
  private nextAfter(anchor: string | null): string | null {
    const items = this.queue().items, start = anchor ? items.findIndex(item => item.id === anchor) + 1 : 0;
    return items.slice(start).find(item => item.state === 'pending')?.id ?? null;
  }
  addQueue(videoId: string, placement: 'end' | 'next'): string {
    if (!this.raw(videoId)) throw new Error('未找到这个视频');
    if (!['end','next'].includes(placement)) throw new Error('无效的队列位置');
    return this.transaction(() => {
      const queue = this.queue(), id = randomUUID();
      this.db.prepare('INSERT INTO queue_items(id,video_id,position,added_at) VALUES(?,?,?,?)')
        .run(id,videoId,queue.items.length,new Date().toISOString());
      if (placement === 'next') {
        const ids = queue.items.map(item => item.id), index = queue.anchorItemId ? ids.indexOf(queue.anchorItemId) + 1 : 0;
        ids.splice(index,0,id); this.orderQueue(ids);
      }
      this.db.prepare('UPDATE queue_state SET revision=revision+1,next_id=?').run(placement === 'next' || !queue.nextItemId ? id : queue.nextItemId);
      return id;
    });
  }
  removeQueue(id: string): void {
    this.transaction(() => {
      const queue = this.queue(), index = queue.items.findIndex(item => item.id === id);
      if (index < 0) throw new Error('队列条目已被移除');
      const next = queue.nextItemId === id ? queue.items.slice(index+1).find(item => item.state === 'pending')?.id ?? null : queue.nextItemId;
      this.db.prepare('DELETE FROM queue_items WHERE id=?').run(id);
      this.orderQueue(queue.items.filter(item => item.id !== id).map(item => item.id));
      this.db.prepare('UPDATE queue_state SET revision=revision+1,anchor_id=?,next_id=?')
        .run(queue.anchorItemId === id ? null : queue.anchorItemId,next);
    });
  }
  reorderQueue(ids: string[], revision: number): void {
    this.transaction(() => {
      const queue = this.queue(), expected = new Set(queue.items.map(item => item.id));
      if (revision !== queue.revision) throw new Error('队列已更新，请重新排序');
      if (ids.length !== expected.size || new Set(ids).size !== ids.length || ids.some(id => !expected.has(id))) throw new Error('无效的队列顺序');
      this.orderQueue(ids);
      this.db.prepare('UPDATE queue_state SET revision=revision+1,next_id=?').run(this.nextAfter(queue.anchorItemId));
    });
  }
  setQueueNext(id: string): void {
    const item = this.queueItem(id), queue = this.queue();
    if (id === queue.anchorItemId) { this.addQueue(String(item.video_id),'next'); return; }
    this.transaction(() => {
      const ids = queue.items.filter(entry => entry.id !== id).map(entry => entry.id);
      ids.splice(queue.anchorItemId ? ids.indexOf(queue.anchorItemId)+1 : 0,0,id); this.orderQueue(ids);
      this.db.prepare("UPDATE queue_items SET state='pending',completed_revision=NULL WHERE id=?").run(id);
      this.db.prepare('UPDATE queue_state SET revision=revision+1,next_id=?').run(id);
    });
  }
  clearQueue(): void {
    this.transaction(() => { this.db.exec('DELETE FROM queue_items'); this.db.exec('UPDATE queue_state SET revision=revision+1,anchor_id=NULL,next_id=NULL'); });
  }
  recordPlayback(event: PlaybackEvent): void {
    const session = event.session;
    this.transaction(() => {
      const old = this.db.prepare('SELECT * FROM play_sessions WHERE id=?').get(session.id);
      if (event.kind === 'begin') {
        if (old) return;
        if (!this.raw(session.videoId)) throw new Error('播放记录的视频不存在');
        this.db.prepare(`INSERT INTO play_sessions(id,video_id,revision,queue_item_id,name,path,mode,requested_position,
          position,duration,status,started_at,updated_at,finished_at,error) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          session.id,session.videoId,session.revision,session.queueItemId,session.name,session.path,session.mode,session.requestedPosition,
          session.position,session.duration,session.status,session.startedAt,session.updatedAt,session.finishedAt,session.error);
        return;
      }
      // Terminal history is immutable: delayed property events cannot reopen or reclassify it.
      if (!old || old.finished_at) return;
      this.db.prepare('UPDATE play_sessions SET position=?,duration=?,status=?,updated_at=?,finished_at=?,error=? WHERE id=?')
        .run(session.position,session.duration,session.status,session.updatedAt,session.finishedAt,session.error,session.id);
      const video = this.raw(session.videoId);
      const item = session.queueItemId ? this.db.prepare('SELECT * FROM queue_items WHERE id=? AND video_id=?').get(session.queueItemId,session.videoId) : null;
      if (!item || video?.revision !== session.revision) return;
      if (old.status === 'loading' && session.mode !== 'seek' && ['playing','paused'].includes(session.status)) {
        this.db.prepare("UPDATE queue_items SET state='pending',completed_revision=NULL WHERE id=?").run(item.id);
        this.db.prepare('UPDATE queue_state SET revision=revision+1,anchor_id=?,next_id=?').run(item.id,this.nextAfter(String(item.id)));
      }
      if (event.kind === 'finish' && session.status === 'ended') {
        this.db.prepare("UPDATE queue_items SET state='completed',completed_revision=? WHERE id=?").run(session.revision,item.id);
        this.db.prepare('UPDATE queue_state SET revision=revision+1').run();
      }
    });
  }
  sessions(): PlaybackSession[] {
    return this.db.prepare('SELECT * FROM play_sessions ORDER BY started_at DESC,rowid DESC LIMIT 50').all().map(row => ({
      id: String(row.id), videoId: String(row.video_id), revision: Number(row.revision), queueItemId: row.queue_item_id as string | null,
      name: String(row.name), path: String(row.path), mode: row.mode as PlaybackSession['mode'], requestedPosition: Number(row.requested_position),
      position: Number(row.position), duration: Number(row.duration), status: row.status as PlaybackSession['status'],
      startedAt: String(row.started_at), updatedAt: String(row.updated_at), finishedAt: row.finished_at as string | null, error: row.error as string | null,
    }));
  }
  close(): void { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); this.db.close(); }
}
