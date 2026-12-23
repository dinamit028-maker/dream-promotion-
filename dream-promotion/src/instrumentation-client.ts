import { initBotId } from 'botid/client/core';
import { BOTID_PROTECT } from '@/lib/botid-paths';

// 2.155.0: Vercel BotID marks the public booking requests — only in a build made on Vercel (NEXT_PUBLIC_BOTID, next.config):
// locally and in the browser tests the page's requests go out exactly as before
if (process.env.NEXT_PUBLIC_BOTID === '1') initBotId({ protect: BOTID_PROTECT });
