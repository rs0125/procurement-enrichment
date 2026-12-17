import 'dotenv/config';
import { prisma, disconnect } from '../src/config/prisma.mjs';
import { MicroMarketRepository } from '../src/models/micromarkets/repository.mjs';
import { diagnostic } from '../src/lib/runtime/diagnostics.mjs';

const args=process.argv.slice(2);
try {
  if (args.some(arg=>!['--dry-run','--apply'].includes(arg)) || args.includes('--apply') && args.includes('--dry-run')) {
    throw new Error('Use --dry-run (default) or --apply');
  }
  const dryRun=!args.includes('--apply'),repository=new MicroMarketRepository(prisma);
  const signal=AbortSignal.timeout(60000),summary={dryRun,scanned:0,changed:0,updated:0};
  let after=0;
  do {
    const page=await repository.page({after,dryRun,signal});
    summary.scanned+=page.scanned;summary.changed+=page.changes.length;summary.updated+=page.updated;
    if (page.changes.length) console.log(JSON.stringify({changes:page.changes,updated:page.updated}));
    after=page.nextAfter;
  } while(after!=null);
  console.log(JSON.stringify({status:'SUCCESS',...summary}));
} catch(error) {
  console.error(JSON.stringify({status:'FAILED',diagnostic:diagnostic(error,{operation:'reconcile_micromarkets'})}));
  process.exitCode=1;
} finally {await disconnect();}
