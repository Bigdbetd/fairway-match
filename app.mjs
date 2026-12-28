import express from 'express';
import { fileURLToPath } from 'node:url';
import { getAccount, registerAccount, sessionLifetimeMs, signIn, signOut } from './accounts.mjs';

import { createMatch, joinMatch, listMatches, leaveOrCancelMatch } from './matches.mjs';

import { findGolfers, getProfile, saveProfile } from './profiles.mjs';
import { changeDuo, findDuos, inviteDuo, listMyDuos } from './duos.mjs';
import { actOnChallenge, listMyChallenges, proposeChallenge } from './challenges.mjs';
import { getSafety, changeBlock, reportSubject, isModerator, listModerationReports, reviewReport } from './safety.mjs';
import { submitResult, actOnResult, getMyRecords, getLeaderboards } from './results.mjs';
import { createTournament, discoverTournaments, listMyTournaments, actOnTournament } from './tournaments.mjs';
import { listChatMessages, reportChatMessage, sendChatMessage } from './chat.mjs';

const cookieName = 'fairway_session';

function readToken(req) {
  return req.headers.cookie?.match(/(?:^|;\s*)fairway_session=([a-f0-9]{64})(?:;|$)/)?.[1];
}

export function createApp(db, { secureCookies = true } = {}) {
  const app = express();
  app.disable('x-powered-by');
  const cookieOptions = { httpOnly: true, secure: secureCookies, sameSite: 'strict', path: '/' };

  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    });
    next();
  });
  app.get('/api/health', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      await db.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'POST' && !req.is('application/json')) {
      return res.status(415).json({ error: 'Send an application/json request' });
    }
    next();
  });
  app.use('/api', express.json({ limit: '8kb' }));

  app.post('/api/accounts', async (req, res) => {
    let account;
    try {
      account = await registerAccount(db, req.body);
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      throw error;
    }
    if (!account) return res.status(409).json({ error: 'Unable to register with that email' });
    res.status(201).json({ account });
  });

  app.post('/api/sessions', async (req, res) => {
    const session = await signIn(db, req.body);
    if (!session) return res.status(401).json({ error: 'Invalid email or password' });
    res.cookie(cookieName, session.token, { ...cookieOptions, maxAge: sessionLifetimeMs });
    res.json({ account: session.account });
  });

  app.get('/api/session', async (req, res) => {
    const account = await getAccount(db, readToken(req));
    if (!account) return res.status(401).json({ error: 'Sign in to continue' });
    res.json({ account });
  });

  app.post('/api/logout', async (req, res) => {
    await signOut(db, readToken(req));
    res.clearCookie(cookieName, cookieOptions);
    res.sendStatus(204);
  });

  app.use(['/api/matches', '/api/profile', '/api/golfers', '/api/duos', '/api/challenges', '/api/tournaments', '/api/records', '/api/leaderboards', '/api/safety', '/api/moderation'], async (req, res, next) => {
    const account = await getAccount(db, readToken(req));
    if (!account) return res.status(401).json({ error: 'Sign in to continue' });
    res.locals.account = account;
    next();
  });

  app.get('/api/safety', async (_req,res) => {
    res.json(await getSafety(db,res.locals.account.id));
  });
  app.post('/api/safety/block', async (req,res) => {
    try {
      if (!await changeBlock(db,res.locals.account.id,req.body))
        return res.status(409).json({error:'Golfer unavailable'});
      res.json({updated:true});
    } catch(error) {
      if(error instanceof TypeError) return res.status(400).json({error:error.message});
      throw error;
    }
  });
  app.post('/api/safety/report', async (req,res) => {
    try {
      const report=await reportSubject(db,res.locals.account.id,req.body);
      if(!report) return res.status(409).json({error:'Report unavailable or already recorded'});
      res.status(201).json({reported:true});
    } catch(error) {
      if(error instanceof TypeError) return res.status(400).json({error:error.message});
      throw error;
    }
  });
  app.use('/api/moderation',async (_req,res,next)=>{
    if(!await isModerator(db,res.locals.account.id)) return res.status(403).json({error:'Moderator access required'});
    next();
  });
  app.get('/api/moderation/reports',async (req,res)=>{
    try {
      res.json({reports:await listModerationReports(db,res.locals.account.id,req.query)});
    } catch(error) {
      if(error instanceof TypeError) return res.status(400).json({error:error.message});
      throw error;
    }
  });
  app.post('/api/moderation/reports/:id/action',async (req,res)=>{
    try {
      const report=await reviewReport(db,res.locals.account.id,Number(req.params.id),req.body);
      if(!report) return res.status(409).json({error:'Report unavailable for that review action'});
      res.json({report});
    } catch(error) {
      if(error instanceof TypeError) return res.status(400).json({error:error.message});
      throw error;
    }
  });

  app.get('/api/profile', async (_req, res) => {
    res.json({ profile: await getProfile(db, res.locals.account.id) });
  });

  app.post('/api/profile', async (req, res) => {
    const profile = await saveProfile(db, res.locals.account.id, req.body);
    if (!profile) return res.status(400).json({ error: 'Enter a city and select a skill level' });
    res.json({ profile });
  });

  app.get('/api/golfers', async (req, res) => {
    const golfers = await findGolfers(db, res.locals.account.id, req.query);
    if (!golfers) return res.status(400).json({ error: 'Invalid golfer search filters' });
    res.json({ golfers });
  });

  app.get('/api/duos', async (_req, res) => {
    res.json({ duos: await listMyDuos(db, res.locals.account.id) });
  });

  app.get('/api/duos/discover', async (req, res) => {
    try {
      res.json({ duos: await findDuos(db, res.locals.account.id, req.query) });
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      throw error;
    }
  });

  app.post('/api/duos/invite', async (req, res) => {
    let duo;
    try {
      duo = await inviteDuo(db, res.locals.account.id, req.body);
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      throw error;
    }
    if (!duo) return res.status(409).json({ error: 'Invitation unavailable or a duo already exists' });
    res.status(201).json({ duo });
  });

  app.post('/api/duos/:id/action', async (req, res) => {
    let duo;
    try {
      duo = await changeDuo(db, res.locals.account.id, Number(req.params.id), req.body?.action);
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      throw error;
    }
    if (!duo) return res.status(409).json({ error: 'Duo unavailable for that action' });
    res.json({ duo });
  });

  app.get('/api/challenges', async (_req, res) => {
    res.json({ challenges: await listMyChallenges(db, res.locals.account.id) });
  });

  app.post('/api/challenges', async (req, res) => {
    let challenge;
    try {
      challenge = await proposeChallenge(db, res.locals.account.id, req.body);
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      throw error;
    }
    if (!challenge) return res.status(409).json({ error: 'Challenge unavailable: both active teams must opt in, have four distinct members, and not already share this tee time' });
    res.status(201).json({ challenge });
  });

  app.post('/api/challenges/:id/action', async (req, res) => {
    let challenge;
    try {
      challenge = await actOnChallenge(db, res.locals.account.id, Number(req.params.id), req.body?.action);
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      throw error;
    }
    if (!challenge) return res.status(409).json({ error: 'Challenge unavailable for that action' });
    res.json({ challenge });
  });

  app.post('/api/challenges/:id/result', async (req, res) => {
    try {
      const result = await submitResult(db, res.locals.account.id, Number(req.params.id), req.body);
      if (!result) return res.status(409).json({ error: 'Result unavailable or changed. Refresh the challenge and try again.' });
      res.status(201).json({ result });
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      throw error;
    }
  });

  app.post('/api/challenges/:id/result/action', async (req, res) => {
    try {
      const result = await actOnResult(db, res.locals.account.id, Number(req.params.id), req.body);
      if (!result) return res.status(409).json({ error: 'Result unavailable or changed. Refresh the challenge.' });
      res.json({ result });
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      throw error;
    }
  });

  app.get('/api/records', async (_req, res) => {
    res.json(await getMyRecords(db, res.locals.account.id));
  });

  app.get('/api/leaderboards', async (req, res) => {
    try {
      res.json(await getLeaderboards(db, res.locals.account.id, req.query));
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      throw error;
    }
  });

  app.get('/api/tournaments', async (_req, res) => {
    res.json({ tournaments: await listMyTournaments(db, res.locals.account.id) });
  });

  app.get('/api/tournaments/discover', async (req, res) => {
    try {
      res.json({ tournaments: await discoverTournaments(db, res.locals.account.id, req.query) });
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      throw error;
    }
  });

  app.post('/api/tournaments', async (req, res) => {
    try {
      const tournament = await createTournament(db, res.locals.account.id, req.body);
      if (!tournament) return res.status(409).json({ error: 'Tournament is no longer available' });
      res.status(201).json({ tournament });
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      throw error;
    }
  });

  app.post('/api/tournaments/:id/action', async (req, res) => {
    try {
      const tournament = await actOnTournament(db, res.locals.account.id, Number(req.params.id), req.body);
      if (!tournament) return res.status(409).json({ error: 'Tournament or application unavailable for that action' });
      res.json({ tournament });
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      throw error;
    }
  });

  function chatRoutes(path, kind) {
    app.get(path, async (req, res) => {
      try {
        const before = req.query.before === undefined ? null :
          typeof req.query.before === 'string' && /^\d+$/.test(req.query.before) ? Number(req.query.before) : NaN;
        const chat = await listChatMessages(db, kind, Number(req.params.id), res.locals.account.id, before);
        if (!chat) return res.status(404).json({ error: 'Chat not available' });
        res.json(chat);
      } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ error: error.message });
        throw error;
      }
    });

    app.post(path, async (req, res) => {
      try {
        const result = await sendChatMessage(db, kind, Number(req.params.id), res.locals.account.id, req.body);
        if (result.status === 'unavailable') return res.status(404).json({ error: 'Chat not available' });
        if (result.status === 'closed') return res.status(409).json({ error: 'This chat is read-only' });
        if (result.status === 'limited') {
          res.set('Retry-After', '60');
          return res.status(429).json({ error: 'Message limit reached. Try again shortly.' });
        }
        res.status(201).json({ message: result.message });
      } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ error: error.message });
        throw error;
      }
    });

    app.post(path + '/:messageId/report', async (req, res) => {
      try {
        const recorded = await reportChatMessage(db, kind, Number(req.params.id),
          res.locals.account.id, Number(req.params.messageId), req.body);
        if (!recorded) return res.status(409).json({ error: 'Report unavailable or already recorded' });
        res.status(201).json({ reported: true });
      } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ error: error.message });
        throw error;
      }
    });
  }

  chatRoutes('/api/duos/:id/chat', 'duo');
  chatRoutes('/api/challenges/:id/chat', 'challenge');
  chatRoutes('/api/tournaments/:id/chat', 'tournament');

  app.post('/api/matches', async (req, res) => {
    const match = await createMatch(db, res.locals.account.id, req.body);
    if (!match) return res.status(400).json({ error: 'Enter a course, a future tee time, a format, and 2–4 players' });
    res.status(201).json({ match });
  });

  app.get('/api/matches', async (_req, res) => {
    res.json({ matches: await listMatches(db, res.locals.account.id) });
  });

  app.post('/api/matches/:id/join', async (req, res) => {
    const matchId = Number(req.params.id);
    if (!Number.isInteger(matchId) || matchId < 1 || matchId > 2147483647) {
      return res.status(400).json({ error: 'Invalid match identifier' });
    }
    const match = await joinMatch(db, res.locals.account.id, matchId);
    if (!match) return res.status(409).json({ error: 'Match is unavailable or you already joined' });
    res.json({ match });
  });

  app.post('/api/matches/:id/action',async(req,res)=>{
    try {
      const match=await leaveOrCancelMatch(db,res.locals.account.id,Number(req.params.id),req.body?.action);
      if(!match) return res.status(409).json({error:'Round unavailable for that action'});
      res.json({match});
    } catch(error) {
      if(error instanceof TypeError) return res.status(400).json({error:error.message});
      throw error;
    }
  });

  app.use(express.static(fileURLToPath(new URL('./public/', import.meta.url))));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large' });
    console.error('API request failed', error.code ?? error.name);
    res.status(500).json({ error: 'Unable to process the request' });
  });
  return app;
}
