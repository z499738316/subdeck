/*
 * 整包配置隐藏订阅链接（纯实现）：deps 提供
 * findHiddenSubscriptionLink / subscriptionAccessTokenForLink / isSubscriptionEnabled /
 * allocateSlug / insertHiddenLink({name,slug,subscriptionName,accessToken,now})。
 * 旧 wrapper（./links.js）注入旧 db/substore/slug 实现。
 */

function linkView(existing) {
  return {
    slug: existing.slug,
    publicPath: existing.publicPath || `/sub/${existing.slug}`,
    created: false,
  };
}

export function createLinkHelpers(deps) {
  function ensureProfileSubscriptionLink(name) {
    const subscriptionName = String(name || '').trim();
    const existing = deps.findHiddenSubscriptionLink(subscriptionName);
    const accessToken = deps.subscriptionAccessTokenForLink(subscriptionName);
    if (existing) return { ...linkView(existing), accessToken };

    const slug = deps.allocateSlug();
    const displayName = `${subscriptionName.slice(0, 70)} · 订阅链接`;
    deps.insertHiddenLink({
      name: displayName,
      slug,
      subscriptionName,
      accessToken,
      now: new Date().toISOString(),
    });
    return {
      slug,
      publicPath: `/sub/${slug}`,
      accessToken,
      created: true,
    };
  }

  /** 保存时预创建隐藏链接；停用订阅不创建，避免无意义记录。 */
  function ensureProfileSubscriptionLinks(config) {
    const list = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
    const results = [];
    for (const item of list) {
      const name = String(item?.name || '').trim();
      if (!name || !deps.isSubscriptionEnabled(name)) continue;
      results.push(ensureProfileSubscriptionLink(name));
    }
    return results;
  }

  function subscriptionLinkInfo(name, { create = true } = {}) {
    if (create) return ensureProfileSubscriptionLink(name);
    const existing = deps.findHiddenSubscriptionLink(name);
    const accessToken = deps.subscriptionAccessTokenForLink(name);
    if (existing) return { ...linkView(existing), accessToken };
    const slug = deps.allocateSlug();
    return {
      slug,
      publicPath: `/sub/${slug}`,
      accessToken,
      created: false,
    };
  }

  return { ensureProfileSubscriptionLink, ensureProfileSubscriptionLinks, subscriptionLinkInfo };
}
