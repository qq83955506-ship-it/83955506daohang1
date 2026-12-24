// 公开 API：/api/public/*
// GET  site   → 前台全部数据（配置+分类+站点+友链+广告）
// POST track  → 访问统计上报，返回今日/昨日/总量/IP
// POST link   → 友链申请
// GET  meta   → 抓取目标站点标题/描述（友链申请自动填充）
import { K, kvGet, kvPut, ensureInit, bumpVisit, readStats, ok, fail, sanitizeFriend, safeUrl, genId } from '../../lib/store.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const action = url.pathname.replace(/^\/api\/public\/?/, '');

  if (action === 'site') {
    await ensureInit(env);
    const [config, categories, sites, friends] = await Promise.all([
      kvGet(env, K.CONFIG, {}),
      kvGet(env, K.CATEGORIES, []),
      kvGet(env, K.SITES, []),
      kvGet(env, K.FRIENDS, []),
    ]);
    const visibleSites = sites.filter(s => !s.hidden && s.url);
// 空简介站点按名称补中文简介（KV 数据不动，仅前台展示）
    const DESC_CN = {
      'YouTube':'全球视频平台','洛雪4K影视网':'4K 影视在线看','影视大全':'影视资源聚合','ping0':'IP 与网络检测',
      '测速网':'在线网速测试','IP纯净度':'IP 风险与纯净度检测','域名注册':'域名注册与管理','CF优选IP':'Cloudflare 优选 IP 列表',
      '网盘搜索':'网盘资源搜索','2925邮箱':'免费邮箱服务','免费5G虚拟主机':'免费虚拟主机','优选反代IP':'优选反代 IP',
      'Chatgtp':'ChatGPT 官方站','免费主机1':'免费主机站点','免费主机2':'免费主机站点','免费主机3':'免费主机站点','免费主机4':'免费主机站点',
      '楠神图床':'站长图床','楠神博客':'欲买桂花同载酒','新闻热点集合':'全网热点聚合','楠神音乐':'站长音乐站',
      '贴吧自动签到面板':'贴吧签到管理','楠神AI工作台':'AI 工具工作台','QQ名片动态演示':'QQ 名片演示页',
      '新年倒计时单页':'新年倒计时','Google邮箱':'Gmail 邮箱','cf资源统计':'Cloudflare 资源统计',
      '楠神域名管理系统':'域名托管管理','10G单页主机':'免费单页主机','懂片帝':'影视资源站','TVbox壳子集合':'TVBox 壳子合集',
      '片库':'影视片库','ppnix':'影视在线看','Atlantic':'影视资源站','追云影视':'影视在线看',
      '楠神email':'站长临时邮箱','Muse':'Muse 官网'
    };
    for (const site of visibleSites) if (!site.desc && DESC_CN[site.name]) site.desc = DESC_CN[site.name];
    // 中文体验归一化：http 第三方背景回退站内图；默认搜索引擎优先必应（国内可达）
    if (config.bg_image && /^http:\/\//i.test(config.bg_image)) config.bg_image = '/images/moren.webp';
    const bingIdx = (config.engines || []).findIndex(e => /bing/i.test(e.label || ''));
    if (bingIdx >= 0) config.default_engine = bingIdx;
    return ok({
      config: {
        sitename: config.sitename, title: config.title, keywords: config.keywords,
        description: config.description, footer_text: config.footer_text,
        bg_image: config.bg_image, overlay_opacity: config.overlay_opacity,
        clock_style: config.clock_style, clock_12h: config.clock_12h,
        quick_tags: config.quick_tags, engines: config.engines, default_engine: config.default_engine,
        stats_enabled: config.stats_enabled, show_ip: config.show_ip,
        link_apply_enabled: config.link_apply_enabled,
        music_enabled: config.music_enabled, music_name: config.music_name, music_url: config.music_url,
        ads_enabled: config.ads_enabled, ads: config.ads,
      },
      categories: [...categories].sort((a, b) => a.sort - b.sort),
      sites: visibleSites.sort((a, b) => a.sort - b.sort),
      friends: friends.filter(f => f.status === 'approved')
        .map(f => ({ ...f, name: (f.name || '').replace('李楠的个人主页', '楠神的个人主页') })),
    }, { 'cache-control': 'public, max-age=60, stale-while-revalidate=300' });
  }

  if (action === 'meta') {
    const target = safeUrl(url.searchParams.get('url'));
    if (!target) return fail('无效的网址');
    try {
      const resp = await fetch(target, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; QifuNavBot/1.0)' },
        redirect: 'follow',
        cf: { cacheTtl: 3600 },
      });
      if (!resp.ok) return fail('目标站点响应异常 ' + resp.status);
      const html = (await resp.text()).slice(0, 200000);
      const pick = (re) => { const m = html.match(re); return m ? m[1].trim().slice(0, 120) : ''; };
      const name = pick(/<title[^>]*>([\s\S]*?)<\/title>/i).replace(/\s+/g, ' ')
        || new URL(target).hostname;
      const description = pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)
        || pick(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
      return ok({ name, description });
    } catch (e) {
      return fail('抓取失败：' + (e.message || '目标站点无法访问'));
    }
  }

  return fail('未知接口', 404, 404);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const action = url.pathname.replace(/^\/api\/public\/?/, '');
  let body = {};
  const ctype = request.headers.get('content-type') || '';
  try {
    if (ctype.includes('application/json')) body = await request.json();
    else {
      const form = await request.formData();
      body = Object.fromEntries(form.entries());
      if (typeof body.site_ids === 'string') body.site_ids = body.site_ids.split(',').filter(Boolean);
    }
  } catch { /* 容忍空 body */ }

  if (action === 'track') {
    await ensureInit(env);
    const config = await kvGet(env, K.CONFIG, {});
    const ip = request.headers.get('CF-Connecting-IP') || '未知';

    // 站点点击 / 曝光统计
    if (body.type === 'click' && body.site_id) {
      const sites = await kvGet(env, K.SITES, []);
      const s = sites.find(x => x.id === body.site_id);
      if (s) { s.clicks = (s.clicks || 0) + 1; await kvPut(env, K.SITES, sites); }
      return ok({});
    }
    if (body.type === 'impression' && Array.isArray(body.site_ids) && body.site_ids.length) {
      const sites = await kvGet(env, K.SITES, []);
      const ids = new Set(body.site_ids.map(String).slice(0, 100));
      let changed = false;
      for (const s of sites) if (ids.has(s.id)) { s.imps = (s.imps || 0) + 1; changed = true; }
      if (changed) await kvPut(env, K.SITES, sites);
      return ok({});
    }

    if (config.stats_enabled === false) return ok({ disabled: true });
    const { today, total } = await bumpVisit(env, ip);
    const stats = await readStats(env);
    return ok({ ...stats, ip: config.show_ip === false ? '' : ip });
  }

  if (action === 'link') {
    const config = await kvGet(env, K.CONFIG, {});
    if (config.link_apply_enabled === false) return fail('友链申请已关闭');
    const item = sanitizeFriend({
      name: body.name, url: body.url, desc: body.desc,
      cat: body.cat, email: body.email, status: 'pending',
    });
    if (!item.name || !item.url) return fail('请填写网站名称和正确的网址');
    const friends = await kvGet(env, K.FRIENDS, []);
    const normalized = item.url.replace(/\/+$/, '');
    if (friends.some(f => f.url && f.url.replace(/\/+$/, '') === normalized && f.status === 'pending')) {
      return fail('该网站已提交过申请，正在审核中');
    }
    if (friends.some(f => f.url && f.url.replace(/\/+$/, '') === normalized && f.status === 'approved')) {
      return fail('该网站已是本站友链');
    }
    // 简易限频：同一 IP 每小时最多 5 条
    const ip = request.headers.get('CF-Connecting-IP') || 'x';
    const rateKey = 'rate:link:' + ip + ':' + Math.floor(Date.now() / 3600000);
    const rate = parseInt(await env.NAV_KV.get(rateKey) || '0', 10);
    if (rate >= 5) return fail('提交过于频繁，请稍后再试');
    await env.NAV_KV.put(rateKey, String(rate + 1), { expirationTtl: 3600 });

    item.id = genId('f');
    friends.unshift(item);
    await kvPut(env, K.FRIENDS, friends);
    return ok({ id: item.id });
  }

  return fail('未知接口', 404, 404);
}
