// Cloudflare Pages Function: /api/texlive/*
// Edge proxy with global CDN Cache API for TeX Live on-demand packages and font metrics.

const UPSTREAM_TEXLIVE_BASE = 'https://texlive2026.texlyre.org';

const BUNDLED_STATIC_FILES = new Set([
  'IEEEtran.cls',
  'acmart.cls',
  'algorithm.sty',
  'algorithmic.sty',
  'algpseudocode.sty',
  'array.sty',
  'binhex.tex',
  'bm.sty',
  'booktabs.sty',
  'caption.sty',
  'caption3.sty',
  'cite.sty',
  'colortbl.sty',
  'enumitem.sty',
  'everysel.sty',
  'fancyhdr.sty',
  'float.sty',
  'hypcap.sty',
  'keyval.tex',
  'listings.sty',
  'longtable.sty',
  'microtype-pdftex.def',
  'microtype.sty',
  'msam10.tfm',
  'msam5.tfm',
  'msam7.tfm',
  'msbm10.tfm',
  'msbm5.tfm',
  'msbm7.tfm',
  'multicol.sty',
  'multirow.sty',
  'mweights.sty',
  'newtx.sty',
  'newtxmath.sty',
  'newtxtext.sty',
  'omlptm.fd',
  'omsptm.fd',
  'ot1ptm.fd',
  'pcrr7t.tfm',
  'phvr7t.tfm',
  'ptmb7t.tfm',
  'ptmr7t.tfm',
  'ptmrc7t.tfm',
  'ptmri7t.tfm',
  'ptmro7t.tfm',
  'ragged2e.sty',
  'setspace.sty',
  'sn-basic.bst',
  'sn-jnl.cls',
  'subcaption.sty',
  't1ptm.fd',
  'tabularx.sty',
  'tfrupee.sty',
  'tfrupee.tfm',
  'titlesec.sty',
  'wrapfig.sty',
  'xcolor.sty',
  'xkeyval.sty',
  'xkeyval.tex',
  'xkvltxp.sty',
  'xkvtxhdr.tex',
  'xkvutils.tex',
  'xkvview.sty',
  'xpatch.sty',
  'xstring.sty',
  'xstring.tex',
  'fontaxes.sty',
  'fontaxes-v1.sty',
  'figureversions.sty',
  'tikz.sty',
  'tikz.code.tex',
  'pgf.sty',
  'pgfrcs.sty',
  'pgfrcs.code.tex',
  'pgfcore.sty',
  'pgfcore.code.tex',
  'pgfsys.sty',
  'pgfsys.code.tex',
  'pgfsys-pdftex.def',
  'pgffor.sty',
  'pgffor.code.tex',
  'pgfkeys.sty',
  'pgfkeys.code.tex',
  'pgfmath.sty',
  'pgfmath.code.tex',
  'pgfutil-common.tex',
  'pgfutil-latex.def',
  'pgfcomp-version-0-65.sty',
  'pgfcomp-version-1-18.sty',
  'pgfcorepoints.code.tex',
  'pgfcorepathconstruct.code.tex',
  'pgfcorepathusage.code.tex',
  'pgfcorescopes.code.tex',
  'pgfcoregraphicstate.code.tex',
  'pgfcoretransformations.code.tex',
  'pgfcorequick.code.tex',
  'pgfcoreobjects.code.tex',
  'pgfcorepathprocessing.code.tex',
  'pgfcorearrows.code.tex',
  'pgfcoreshade.code.tex',
  'pgfcoreimage.code.tex',
  'pgfcoreexternal.code.tex',
  'pgfcorelayers.code.tex',
  'pgfcoretransparency.code.tex',
  'pgfcorepatterns.code.tex',
  'pgfcorerdf.code.tex',
  'pgfkeyslibraryfiltered.code.tex',
  'pgfsys-common-pdf.def',
  'pgf.cfg',
  'pgfsyssoftpath.code.tex',
  'pgfsysprotocol.code.tex',
  'pgfmathutil.code.tex',
  'pgfmathparser.code.tex',
  'pgfmathfunctions.code.tex',
  'pgfmathfunctions.basic.code.tex',
  'pgfmathfunctions.trigonometric.code.tex',
  'pgfmathfunctions.random.code.tex',
  'pgfmathfunctions.comparison.code.tex',
  'pgfmathfunctions.base.code.tex',
  'pgfmathfunctions.round.code.tex',
  'pgfmathfunctions.misc.code.tex',
  'pgfmathfunctions.integerarithmetics.code.tex',
  'pgfmathcalc.code.tex',
  'pgfmathfloat.code.tex',
  'pgfint.code.tex',
  'pgf.revision.tex',
  'tikzlibraryarrows.code.tex',
  'tikzlibrarycalc.code.tex',
  'tikzlibrarypositioning.code.tex',
  'tikzlibraryshapes.code.tex',
  'tikzlibraryshapes.geometric.code.tex',
  'tikzlibraryfit.code.tex',
  'tikzlibrarybackgrounds.code.tex',
  'tikzlibrarymatrix.code.tex',
  'tikzlibrarypatterns.code.tex',
  'tikzlibrarydecorations.code.tex',
  'tikzlibrarydecorations.pathmorphing.code.tex',
  'tikzlibrarydecorations.markings.code.tex',
  'tikzlibraryintersections.code.tex',
  'pgflibraryshapes.code.tex',
  'pgflibraryarrows.code.tex',
  'pgflibraryplotmarks.code.tex',
  'pgflibraryshapes.geometric.code.tex',
  'pgflibrarypatterns.code.tex',
  'pgflibrarydecorations.pathmorphing.code.tex',
  'pgflibrarydecorations.markings.code.tex',
  'pgflibraryintersections.code.tex',
  'pgflibraryshapes.misc.code.tex',
  'pgflibraryshapes.symbols.code.tex',
  'pgfmoduleshapes.code.tex',
  'pgfmoduleplot.code.tex',
  'pgfmodulematrix.code.tex',
  'pgfmoduledecorations.code.tex',
  'pgfmodulenonlineartransformations.code.tex',
  'pgfmoduleparser.code.tex',
  'pgfmoduleoo.code.tex',
  'pgfmoduleanimations.code.tex',
  'pgfsysanimations.code.tex',
  'pgflibraryarrows.meta.code.tex',
  'tikzlibraryarrows.meta.code.tex',
  'cuted.sty',
  'capt-of.sty',
  'tocloft.sty',
  'lmodern.sty',
  'flushend.sty',
  'pgflibraryplothandlers.code.tex',
  'tikzlibrarytopaths.code.tex',
  'tikzlibrarytrees.code.tex',
  'tikzlibraryscopes.code.tex',
  'tikzlibraryshadows.code.tex',
  'tikzlibrarychains.code.tex',
  'tikzlibrarythrough.code.tex',
  'tikzlibrarydecorations.shapes.code.tex',
  'pgflibraryfpu.code.tex',
  'tikzlibraryfpu.code.tex',
  'tikzlibraryshapes.misc.code.tex',
  'tikzlibraryshapes.symbols.code.tex',
  'tikzlibraryshapes.arrows.code.tex',
  'tikzlibraryshapes.callouts.code.tex',
  'tikzlibraryshapes.multipart.code.tex',
  'pgflibraryshapes.arrows.code.tex',
  'pgflibraryshapes.callouts.code.tex',
  'pgflibraryshapes.multipart.code.tex',
]);

function resolveTexContentType(path: string): string | null {
  if (
    path.endsWith('.cls') ||
    path.endsWith('.sty') ||
    path.endsWith('.tex') ||
    path.endsWith('.def') ||
    path.endsWith('.fd') ||
    path.endsWith('.bst') ||
    path.endsWith('.cfg')
  ) {
    return 'text/plain; charset=utf-8';
  }
  if (path.endsWith('.tfm')) {
    return 'application/x-tex-tfm';
  }
  if (
    path.endsWith('.vf') ||
    path.endsWith('.pfb') ||
    path.endsWith('.otf') ||
    path.endsWith('.ttf')
  ) {
    return 'application/octet-stream';
  }
  return null;
}

export const onRequest: PagesFunction = async (context) => {
  const url = new URL(context.request.url);
  const subpath = url.pathname.replace(/^\/api\/texlive\//, '');

  if (!subpath || subpath.includes('..')) {
    return new Response('Not Found', { status: 404 });
  }

  if (context.request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (context.request.method !== 'GET' && context.request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  const edgeCache = (caches as unknown as { default?: Cache }).default;
  const cacheKey = new Request(url.toString(), { method: 'GET' });

  // 0. Instant Cloudflare PoP Edge Cache check
  if (edgeCache) {
    const cachedHit = await edgeCache.match(cacheKey);
    if (cachedHit) {
      return context.request.method === 'HEAD'
        ? new Response(null, { status: cachedHit.status, headers: cachedHit.headers })
        : cachedHit;
    }
  }

  // 1. Serve from local /packages/ if present in BUNDLED_STATIC_FILES
  const filename = decodeURIComponent(subpath.slice(subpath.lastIndexOf('/') + 1));
  if (filename && BUNDLED_STATIC_FILES.has(filename)) {
    try {
      const packageUrl = new URL(`/packages/${encodeURIComponent(filename)}`, url.origin);
      const localRes = await fetch(packageUrl.toString());
      const contentType = localRes.headers.get('content-type') || '';
      if (localRes.ok && localRes.body && !contentType.includes('text/html')) {
        const headers = new Headers(localRes.headers);
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
        headers.set('Access-Control-Allow-Origin', '*');
        headers.set('Access-Control-Expose-Headers', 'fileid, Content-Length');
        headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
        const forcedCt = resolveTexContentType(filename);
        if (forcedCt) headers.set('Content-Type', forcedCt);

        const response = new Response(localRes.body, { status: 200, headers });
        if (edgeCache) {
          context.waitUntil(edgeCache.put(cacheKey, response.clone()));
        }
        return context.request.method === 'HEAD'
          ? new Response(null, { status: 200, headers })
          : response;
      }
    } catch {
      // Fall through to upstream
    }
  }

  // 2. Fetch from upstream TeX Live server with HTML poison guard + Edge Cache persistence
  const rawEnvEndpoint =
    ((context.env as Record<string, unknown>)?.VITE_TEXLIVE_REMOTE_ENDPOINT as string) ||
    ((context.env as Record<string, unknown>)?.TEXLIVE_REMOTE_ENDPOINT as string);

  const isValidUpstream = (ep?: string): boolean => {
    if (!ep || typeof ep !== 'string') return false;
    const trimmed = ep.trim().toLowerCase();
    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) return false;
    if (
      trimmed.includes('/api/texlive') ||
      trimmed.includes('teeex.pages.dev') ||
      trimmed.includes('.up.railway.app') ||
      trimmed.includes('your-texlive-service') ||
      trimmed.includes('127.0.0.1') ||
      trimmed.includes('localhost')
    ) {
      return false;
    }
    return true;
  };

  const primaryBase = isValidUpstream(rawEnvEndpoint)
    ? rawEnvEndpoint!.trim().replace(/\/+$/, '')
    : UPSTREAM_TEXLIVE_BASE;

  const candidateBases =
    primaryBase === UPSTREAM_TEXLIVE_BASE
      ? [UPSTREAM_TEXLIVE_BASE]
      : [primaryBase, UPSTREAM_TEXLIVE_BASE];

  for (const base of candidateBases) {
    const upstreamUrl = `${base}/${subpath}`;
    try {
      const upstreamRes = await fetch(upstreamUrl, {
        signal: AbortSignal.timeout(4000),
        headers: {
          'User-Agent': 'Teeex-Edge-Proxy/2.0',
          'Accept': '*/*',
        },
        cf: {
          cacheTtl: 31536000,
          cacheEverything: true,
        },
      });

      const upstreamCt = upstreamRes.headers.get('content-type') || '';
      if (upstreamRes.ok && upstreamRes.body && !upstreamCt.includes('text/html')) {
        const headers = new Headers(upstreamRes.headers);
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
        headers.set('Access-Control-Allow-Origin', '*');
        headers.set('Access-Control-Expose-Headers', 'fileid, Content-Length');
        headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
        const forcedCt = resolveTexContentType(subpath);
        if (forcedCt) headers.set('Content-Type', forcedCt);

        const response = new Response(upstreamRes.body, {
          status: upstreamRes.status,
          headers,
        });
        if (edgeCache) {
          context.waitUntil(edgeCache.put(cacheKey, response.clone()));
        }
        return context.request.method === 'HEAD'
          ? new Response(null, { status: upstreamRes.status, headers })
          : response;
      }
    } catch {
      // Try next upstream candidate
    }
  }

  // Cache negative responses briefly (1h for missing font metrics, 60s otherwise)
  const missTtl = subpath.endsWith('.vf') || subpath.endsWith('.tfm') ? 3600 : 60;
  const notFoundRes = new Response('Not Found', {
    status: 404,
    headers: {
      'Cache-Control': `public, max-age=${missTtl}`,
      'Access-Control-Allow-Origin': '*',
    },
  });
  if (edgeCache) {
    context.waitUntil(edgeCache.put(cacheKey, notFoundRes.clone()));
  }
  return notFoundRes;
};