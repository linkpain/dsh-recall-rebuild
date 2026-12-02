/**
 * 记忆识海 · 客户端面板(DSH Web GUI 插件,预编译单文件)。
 *
 * 这个文件由宿主直接当脚本加载,形状固定:window.__ModuleLoader__.load({ id, factory })。
 * 没有构建步骤 —— 面板本体是一个 iframe,指向宿主 webServer 的同源路由
 * /recall-rebuild/sea/(静态页面 + 数据都在那边),所以这里只需要注册两个槽位:
 *
 * - 'main'              → 主区域整块面板(key = 面板 id);
 * - 'sidebar.panellist' → 左侧图标行(必须与 main 的 key 相同才能选中)。
 *
 * 为什么用 iframe 而不是把 Canvas 渲染器搬进 React:渲染器是零依赖的 ES 模块
 * (sea-core.js / sea-view.js),直接当 <script type="module"> 跑最省事,
 * 也不会和宿主的 React 版本、构建产物打架。
 *
 * 注册顺序有个硬约束(照抄 dsh-mcp-connector lib/client.js:3096 的注释):
 * main 必须先就绪,否则宿主会拒绝选中「缺页面」的侧边栏行。两个槽位的
 * inject 回调谁先触发不确定,所以侧边栏行要等 mainReady 之后再注册。
 */
window.__ModuleLoader__.load({
  id: 'dsh-recall-rebuild',
  factory: function (require) {
    var module = { exports: {} };
    var React = require('react');

    /** 面板 id:main 的 key 与 panellist 的 id 必须一致。 */
    var PANEL_ID = 'recall-rebuild-sea';
    /** 同源路由(与宿主 src/web.ts 的 SEA_ROUTE_PREFIX 对应)。 */
    var PANEL_URL = '/recall-rebuild/sea/';
    /** 设置页 id:导航行与页面用同一个 id,与宿主设置服务的约定一致。 */
    var SETTINGS_ID = 'recall-rebuild';
    var SETTINGS_URL = '/recall-rebuild/settings/';

    function SeaPanel() {
      return React.createElement('iframe', {
        title: '记忆识海',
        src: PANEL_URL,
        // allow-same-origin 让面板里的 fetch('./data') 走同源;
        // 不给 allow-scripts 以外的权限:面板不需要弹窗、下载、表单。
        sandbox: 'allow-scripts allow-same-origin',
        style: {
          width: '100%',
          height: '100%',
          border: 0,
          display: 'block',
          background: '#05070d',
        },
      });
    }

    /**
     * 设置页本体 —— 与识海面板同一套做法:页面在宿主 webServer 的同源路由上,
     * 这里只放一个 iframe。好处是设置页可以用最朴素的 HTML 写,不必跟着宿主的
     * React 版本与构建产物走。
     */
    function SettingsPanel() {
      return React.createElement('iframe', {
        title: '回忆重建设置',
        src: SETTINGS_URL,
        sandbox: 'allow-scripts allow-same-origin',
        style: {
          width: '100%',
          // 设置页是长列表,给它一个能滚的高度,而不是跟着 iframe 默认的 150px。
          height: '100%',
          minHeight: 520,
          border: 0,
          display: 'block',
          background: 'transparent',
          colorScheme: 'dark',
        },
      });
    }

    /** 侧边栏图标:一个「星点 + 连线」的极简标记。 */
    function SeaIcon(props) {
      var size = (props && props.size) || 16;
      return React.createElement(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
        },
        React.createElement('path', { d: 'M6 8.5 11 6l4.5 3.5-1.5 5L8.5 16z' }),
        React.createElement('path', { d: 'M11 6V3.5M15.5 9.5 19 8M14 14.5 16.5 18M8.5 16 5.5 19' }),
        React.createElement('circle', { cx: 6, cy: 8.5, r: 1.1, fill: 'currentColor', stroke: 'none' }),
        React.createElement('circle', { cx: 11, cy: 6, r: 1.1, fill: 'currentColor', stroke: 'none' }),
        React.createElement('circle', { cx: 15.5, cy: 9.5, r: 1.1, fill: 'currentColor', stroke: 'none' }),
        React.createElement('circle', { cx: 14, cy: 14.5, r: 1.1, fill: 'currentColor', stroke: 'none' }),
        React.createElement('circle', { cx: 8.5, cy: 16, r: 1.1, fill: 'currentColor', stroke: 'none' }),
      );
    }

    module.exports = {
      inject: ['slots'],
      apply: function (ctx) {
        // 两个槽位是否就绪是独立事件,谁先到不确定;侧边栏行要等 main 就绪。
        var mainReady = false;
        var panelListReady = false;
        var entryDispose = null;

        var syncEntry = function () {
          if (mainReady && panelListReady && entryDispose === null) {
            entryDispose = ctx.slots.register(
              { name: 'sidebar.panellist', id: PANEL_ID, order: 30, label: '记忆识海' },
              SeaIcon,
            );
          } else if (!(mainReady && panelListReady) && entryDispose !== null) {
            entryDispose();
            entryDispose = null;
          }
        };

        ctx.slots.inject('main', function () {
          var disposeMain = ctx.slots.register(
            { name: 'main', key: PANEL_ID },
            SeaPanel,
          );
          mainReady = true;
          syncEntry();
          return function () {
            mainReady = false;
            syncEntry();
            disposeMain();
          };
        });

        ctx.slots.inject('sidebar.panellist', function () {
          panelListReady = true;
          syncEntry();
          return function () {
            panelListReady = false;
            syncEntry();
          };
        });

        // ── 设置页 ──────────────────────────────────────────────
        // 页面(settings.section)与导航图标(settings.section.icon)是**两个独立槽**:
        // 宿主可以只声明其中一个。图标缺失只是退化成默认齿轮,页面必须照常出现,
        // 所以图标单独注册、单独 try,失败不影响页面。
        // 用 inject 而不是直接 register:宿主没声明这个槽时,cordis 会等它,
        // 而不是在启动时报「未知槽位」。
        ctx.slots.inject('settings.section', function () {
          var disposers = [];
          try {
            disposers.push(
              ctx.slots.register(
                {
                  name: 'settings.section',
                  id: SETTINGS_ID,
                  order: 40,
                  // label 用函数:本机三个有设置页的插件(trae / workbuddy /
                  // better-sidebar)注册 settings.section 都是 label: () => t(...),
                  // 宿主在导航行渲染时按函数取值。传字面串能过 on 侧,但槽的渲染
                  // 约定就是函数,这里跟随已知可用的形状。
                  label: function () { return '回忆重建'; },
                },
                SettingsPanel,
              ),
            );
            try {
              disposers.push(
                ctx.slots.inject('settings.section.icon', function () {
                  return ctx.slots.register(
                    { name: 'settings.section.icon', id: SETTINGS_ID },
                    SeaIcon,
                  );
                }),
              );
            } catch (err) {
              console.error('[dsh-recall-rebuild] 设置页图标注册失败(不影响页面):', err);
            }
          } catch (err) {
            for (var i = 0; i < disposers.length; i++) {
              try { disposers[i](); } catch (e) { /* 卸载期忽略 */ }
            }
            throw err;
          }
          return function () {
            for (var j = 0; j < disposers.length; j++) {
              try { disposers[j](); } catch (e) { /* 卸载期忽略 */ }
            }
          };
        });
      },
    };
    return module.exports;
  },
});
