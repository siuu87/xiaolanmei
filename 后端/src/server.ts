import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { env } from './config/env.js';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { initDatabase } from './db/client.js';
import { healthRoutes } from './routes/health.js';
import { chatRoutes } from './routes/chat.js';
import { conversationRoutes } from './routes/conversations.js';
import { messageRoutes } from './routes/messages.js';
import { searchRoutes } from './routes/search.js';
import { promptRoutes } from './routes/prompts.js';
import { styleRuleRoutes } from './routes/styleRules.js';
import { memoryRoutes } from './routes/memories.js';
import { summaryRoutes } from './routes/summaries.js';
import { settingsRoutes } from './routes/settings.js';
import { stationsRoutes } from './routes/stations.js';
import { toolRoutes } from './routes/tools.js';
import { mcpRoutes } from './routes/mcp.js';
import { agentRoutes } from './routes/agent.js';
import { syncRoutes } from './routes/sync.js';
import { uploadRoutes } from './routes/upload.js';
import { tokenStatsRoutes } from './routes/tokenStats.js';
import { billingRoutes } from './routes/billing.js';
import { diaryRoutes } from './routes/diaries.js';
import { todoRoutes } from './routes/todos.js';
import { lifeRoutes } from './routes/life.js';
import { giftRoutes } from './routes/gifts.js';
import { pluginWishlistRoutes } from './routes/pluginWishlist.js';
import { wishClipRoutes } from './routes/wishClips.js';
import { memorialRoutes } from './routes/memorials.js';
import { momentRoutes } from './routes/moments.js';
import { taskRoutes } from './routes/tasks.js';
import { noteRoutes } from './routes/notes.js';
import { periodRoutes } from './routes/period.js';
import { moodRoutes } from './routes/moods.js';
import { watchlistRoutes } from './routes/watchlist.js';
import { watchRoomRoutes } from './routes/watchRoom.js';
import { watchCatalogRoutes } from './routes/watchCatalog.js';
import { watchCompanionRoutes } from './routes/watchCompanion.js';
import { courseRoutes } from './routes/courses.js';
import { timetableConfigRoutes } from './routes/timetableConfig.js';
import { stickerRoutes } from './routes/stickers.js';
import { visionRoutes } from './routes/vision.js';
import { ragRoutes } from './routes/rag.js';
import { skillRoutes } from './routes/skills.js';
import { memoRoutes } from './routes/memo.js';
import { profileRoutes } from './routes/profiles.js';
import { readingRoutes } from './routes/reading.js';
import { radioRoutes } from './routes/radio.js';
import { voiceRoutes } from './routes/voice.js';
import { dishRoutes } from './routes/dishes.js';
import { dietRoutes } from './routes/diet.js';
import { tavernRoutes } from './routes/tavern.js';
import { sillytavernRoutes } from './routes/sillytavern.js';
import { phoneRoutes } from './routes/phone.js';
import { phoneControlRoutes } from './routes/phoneControl.js';
import { callRoutes } from './routes/calls.js';
import { captionRoutes } from './routes/captions.js';
import { galleryRoutes } from './routes/gallery.js';
import { openSourceRoutes } from './routes/openSource.js';
import { sleepAudioRoutes } from './routes/sleepAudio.js';
import { characterRoutes } from './routes/character.js';
import { gameRoutes } from './routes/games.js';
import { uiPresetRoutes } from './routes/uiPreset.js';
import { pushRoutes } from './routes/push.js';
import { thoughtRoutes } from './routes/thoughts.js';
import { xinchaoRoutes } from './routes/xinchao.js';
import { ombreDashboardRoutes } from './routes/ombreDashboard.js';
import { paivoiceRoutes } from './routes/paivoice.js';
import { deviceRoutes } from './routes/device.js';
import { weatherRoutes } from './routes/weather.js';
import { userProfileRoutes } from './routes/userProfile.js';
import { heatmapRoutes } from './routes/heatmap.js';
import { ticketRoutes } from './routes/tickets.js';
import { workRoutes } from './routes/work.js';
import { automationRoutes } from './routes/automations.js';
import { proactiveRoutes } from './routes/proactive.js';
import { workThreadRoutes } from './routes/workThreads.js';
import { recoverStaleWorkRuns } from './services/workRunner.js';
import { startUserProfileScheduler } from './services/userProfileAuto.js';
import { rememberMeProxyRoutes } from './routes/rememberMeProxy.js';
import { seedBuiltinSkills } from './services/skillEngine.js';
import { seedPersonaModules } from './persona/seed.js';
import { startMailScheduler } from './services/mailScheduler.js';
import { startGalleryAutoClassify } from './services/galleryAI.js';
import { startDiaryMomentScheduler } from './services/diaryMomentAuto.js';
import { startAutomationScheduler } from './services/automationRunner.js';
import { startOpenSourceAutoScheduler } from './services/openSourceAuto.js';

async function main(): Promise<void> {
  // 初始化数据库（建表，幂等）
  initDatabase();
  // 幂等初始化内置技能（阶段 11）
  await seedBuiltinSkills();
  // 幂等播种五模块人设（只补缺失，不覆盖面板里的编辑）
  seedPersonaModules();

  const app = Fastify({ logger: true });

  // 开发阶段放开 CORS；后续上 VPS 由 nginx 反代同源后按需收紧
  await app.register(cors, { origin: true });

  // R10：/api/* 一律不进浏览器/代理缓存（会话、待办、天气等实时数据不能吃旧响应）。
  // 必须在各路由 register 之前挂，才能覆盖下面所有 /api 路由（含 Remember-Me 代理里的 /api/v1/*）。
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.url === '/api' || request.url.startsWith('/api/')) {
      reply.header('Cache-Control', 'no-store');
    }
    return payload;
  });

  // 路由统一挂在 /api 前缀下
  await app.register(healthRoutes, { prefix: '/api' });
  await app.register(chatRoutes, { prefix: '/api' });
  await app.register(conversationRoutes, { prefix: '/api' });
  await app.register(messageRoutes, { prefix: '/api' });
  await app.register(searchRoutes, { prefix: '/api' });
  await app.register(promptRoutes, { prefix: '/api' });
  await app.register(styleRuleRoutes, { prefix: '/api' });
  await app.register(memoryRoutes, { prefix: '/api' });
  await app.register(summaryRoutes, { prefix: '/api' });
  await app.register(settingsRoutes, { prefix: '/api' });
  await app.register(stationsRoutes, { prefix: '/api' });
  await app.register(toolRoutes, { prefix: '/api' });
  await app.register(mcpRoutes, { prefix: '/api' });
  await app.register(agentRoutes, { prefix: '/api' });
  await app.register(syncRoutes, { prefix: '/api' });
  await app.register(uploadRoutes, { prefix: '/api' });

  // 深夜来信：AI 不定时抓取（启动后自己跑，失败静默重试）
  startMailScheduler();
  // 23:30 把当天的「此刻」整理成日记（失败静默，第二天再来）
  startDiaryMomentScheduler();
  await app.register(tokenStatsRoutes, { prefix: '/api' });
  await app.register(billingRoutes, { prefix: '/api' });
  await app.register(diaryRoutes, { prefix: '/api' });
  await app.register(todoRoutes, { prefix: '/api' });
  await app.register(lifeRoutes, { prefix: '/api' });
  await app.register(giftRoutes, { prefix: '/api' });
  await app.register(pluginWishlistRoutes, { prefix: '/api' });
  await app.register(wishClipRoutes, { prefix: '/api' });
  await app.register(memorialRoutes, { prefix: '/api' });
  await app.register(momentRoutes, { prefix: '/api' });
  await app.register(taskRoutes, { prefix: '/api' });
  await app.register(noteRoutes, { prefix: '/api' });
  await app.register(periodRoutes, { prefix: '/api' });
  await app.register(moodRoutes, { prefix: '/api' });
  await app.register(watchlistRoutes, { prefix: '/api' });
  await app.register(watchRoomRoutes, { prefix: '/api' });
  await app.register(watchCatalogRoutes, { prefix: '/api' });
  await app.register(watchCompanionRoutes, { prefix: '/api' });
  await app.register(courseRoutes, { prefix: '/api' });
  await app.register(timetableConfigRoutes, { prefix: '/api' });
  await app.register(stickerRoutes, { prefix: '/api' });
  await app.register(visionRoutes, { prefix: '/api' });
  await app.register(ragRoutes, { prefix: '/api' });
  await app.register(skillRoutes, { prefix: '/api' });
  await app.register(memoRoutes, { prefix: '/api' });
  await app.register(profileRoutes, { prefix: '/api' });
  await app.register(readingRoutes, { prefix: '/api' });
  await app.register(radioRoutes, { prefix: '/api' });
  // 2026-12-20 聊天双向语音：MiniMax ASR 转写 + MiniMax TTS 朗读（/api/voice/*）
  await app.register(voiceRoutes, { prefix: '/api' });
  await app.register(dishRoutes, { prefix: '/api' });
  await app.register(dietRoutes, { prefix: '/api' });
  await app.register(tavernRoutes, { prefix: '/api' });
  await app.register(sillytavernRoutes, { prefix: '/api' });
  await app.register(phoneRoutes, { prefix: '/api' });
  await app.register(phoneControlRoutes, { prefix: '/api' });
  await app.register(callRoutes, { prefix: '/api' });
  await app.register(captionRoutes, { prefix: '/api' });
  await app.register(galleryRoutes, { prefix: '/api' });
  await app.register(openSourceRoutes, { prefix: '/api' });
  await app.register(sleepAudioRoutes, { prefix: '/api' });
  await app.register(characterRoutes, { prefix: '/api' });
  await app.register(gameRoutes, { prefix: '/api' });
  await app.register(uiPresetRoutes, { prefix: '/api' });
  await app.register(pushRoutes, { prefix: '/api' });
  await app.register(thoughtRoutes, { prefix: '/api' });
  await app.register(xinchaoRoutes, { prefix: '/api' });
  await app.register(ombreDashboardRoutes, { prefix: '/api' });
  await app.register(paivoiceRoutes, { prefix: '/api' });
  await app.register(deviceRoutes, { prefix: '/api' });
  await app.register(weatherRoutes, { prefix: '/api' });
  await app.register(userProfileRoutes, { prefix: '/api' });
  await app.register(heatmapRoutes, { prefix: '/api' });
  await app.register(ticketRoutes, { prefix: '/api' });
  await app.register(workRoutes, { prefix: '/api' });
  await app.register(automationRoutes, { prefix: '/api' });
  await app.register(proactiveRoutes, { prefix: '/api' });
  // M10（2026-12-19）：后台工作线程 / 深度研究路由（E7 + E10）
  await app.register(workThreadRoutes, { prefix: '/api' });

  // Remember-Me 反向代理（记忆相册）：浏览器走 3001，后端转发到内部 8787 侧车。
  // 必须在 SPA fallback 之前注册，路径 /dashboard、/dashboard/static/*、/api/v1/* 才不会被回退成 index.html。
  await rememberMeProxyRoutes(app);

  /*
   * Host 化（阶段 1）：前端产物就托管在这里，一个进程=完整应用。
   *
   * - 生产：`前端/` 先 `npm run build`，本服务直接把 dist 当静态根目录，
   *   访问 http://localhost:3001/ 就是完整 App，不再需要 Vite dev server 或 nginx。
   * - 开发：dist 不存在（或没 build 过）时静默跳过，dev 仍走 5173 + /api 代理，行为不变。
   * - SPA fallback：任何非 /api 的 GET 都回 index.html，前端路由（/sky、/tavern…）刷新不 404。
   */
  // server.ts 在 后端/src/ 下，退两级才是仓库根；Docker 部署时用 WEB_ROOT 显式指定
  const webRoot =
    process.env.WEB_ROOT ?? fileURLToPath(new URL('../../前端/dist', import.meta.url));
  if (existsSync(webRoot)) {
    /*
     * R10 静态缓存策略（与前端 public/sw.js 的 blueberry-shell-v5 配合）：
     * - /assets/*：文件名带内容 hash，长缓存一年 + immutable，重复访问不再回源；
     * - index.html / sw.js / version.json：必须每次回源校验，避免发版后旧壳引旧 chunk / 旧 SW 不更新；
     * - 其余根目录静态文件（图标、manifest 等）：短缓存 1 小时。
     * ETag / Last-Modified 仍由 @fastify/static 默认生成，支持 304 协商。
     */
    const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable';
    const CACHE_REVALIDATE = 'no-cache, no-store, must-revalidate';
    const CACHE_SHORT = 'public, max-age=3600';
    const cacheControlFor = (filePath: string): string => {
      const rel = path.relative(webRoot, filePath).split(path.sep).join('/');
      if (rel.startsWith('assets/')) return CACHE_IMMUTABLE;
      if (rel.endsWith('.html') || rel === 'sw.js' || rel === 'version.json') return CACHE_REVALIDATE;
      return CACHE_SHORT;
    };
    await app.register(fastifyStatic, {
      root: webRoot,
      prefix: '/',
      cacheControl: false, // 关掉默认的 max-age=0，统一由 setHeaders 按文件类型写入
      setHeaders: (res, filePath) => {
        res.setHeader('Cache-Control', cacheControlFor(filePath));
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api')) {
        // SPA fallback 返回的也是 index.html：同样禁止缓存，否则发版后仍加载旧壳
        reply.header('Cache-Control', CACHE_REVALIDATE);
        return reply.sendFile('index.html');
      }
      return reply.status(404).send({ message: 'Not Found' });
    });
    console.log(`📦 前端产物已托管: ${webRoot}（单端口 Host 模式）`);
  } else {
    console.log(`ℹ️  未找到前端产物（${webRoot}），仅提供 /api（dev 模式）`);
  }

  await app.listen({ port: env.port, host: '0.0.0.0' });
  console.log(`✅ 小蓝莓后端已启动: http://localhost:${env.port}/api/health`);
  if (existsSync(webRoot)) {
    console.log(`🌐 完整应用入口: http://localhost:${env.port}/`);
  }
  // 相册：新图自动分类 + 每 5 分钟补一次积压（没配识图模型会静默跳过）
  startGalleryAutoClassify();
  startUserProfileScheduler();
  // M8（2026-12-19）：定时任务调度器（每 60s 扫一次到期的自动任务；安静时段定时消息顺延到早上）
  startAutomationScheduler();
  // 2026-12-20：开源汇总自动检查——「技能 · 提示词」分组（小机恋爱进修指南）每 15 天自动去 GitHub 查新版
  startOpenSourceAutoScheduler();
  // M10（2026-12-19）：启动恢复——上次进程退出时仍 running 的后台线程 / 步骤收敛为 error / failed / skipped
  recoverStaleWorkRuns();
}

main().catch((err) => {
  console.error('后端启动失败：', err);
  process.exit(1);
});
