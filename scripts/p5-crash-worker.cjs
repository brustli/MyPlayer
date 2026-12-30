const path=require('node:path');
const {LibraryDatabase}=require('../dist/electron/library-database');
const {FileOperations}=require('../dist/electron/file-operations');
const root=path.resolve(__dirname,'..'),[data,tokenStage,id,destination]=process.argv.slice(2);
if(!data?.startsWith(path.join(root,'.p5-smoke')+path.sep))throw new Error('Crash fixture must be project-local');
const database=new LibraryDatabase(path.join(data,'library.sqlite'));
const operations=new FileOperations(database,root,data,()=>null,()=>{},work=>work(),async()=>{throw new Error('No recycling in crash fixture');},stage=>{if(stage===tokenStage)process.exit(37);});
(async()=>{const plan=await operations.prepare('move',[id],undefined,destination);if(plan.items.some(item=>item.problem))throw new Error(JSON.stringify(plan));operations.start(plan.token,false);await operations.settled();database.close();process.exit(0);})().catch(error=>{console.error(error);process.exit(1);});
