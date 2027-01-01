/**
 * Copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { Option as ProgramOption } from 'commander';
import * as mcpServer from '../utils/mcp/server';
import { commaSeparatedList, defaultCodegenLanguage, dotenvFileLoader, enumParser, headerParser, numberParser, resolutionParser, resolveCLIConfigForMCP, semicolonSeparatedList } from './config';
import { setupExitWatchdog } from './watchdog';
import { bindOptionsFromConfig, createBrowserWithInfo, createIdleTimer } from './browserFactory';
import { BrowserBackend } from '../backend/browserBackend';
import { filteredTools } from '../backend/tools';
import { testDebug } from './log';
import { packageJSON } from '../../package';

import type { Command } from 'commander';
import type { ClientInfo } from '../utils/mcp/server';
import type { BindOptions, BrowserWithInfo } from './browserFactory';
import type * as playwright from '../../..';

const version = packageJSON.version;

export function decorateMCPCommand(command: Command) {
  command
      .option('--allowed-hosts <hosts...>', 'comma-separated list of host names that clients use to reach this server. localhost, IP addresses and the host passed via --host are always allowed; other hosts must be listed explicitly. Pass \'*\' to disable the host check.', commaSeparatedList)
      .option('--allowed-origins <origins>', 'semicolon-separated list of TRUSTED origins to allow the browser to request. Default is to allow all.\nImportant: *does not* serve as a security boundary and *does not* affect redirects. ', semicolonSeparatedList)
      .option('--allow-unrestricted-file-access', 'allow access to files outside of the workspace roots. Also allows unrestricted access to file:// URLs. By default access to file system is restricted to workspace root directories (or cwd if no roots are configured) only, and navigation to file:// URLs is blocked.')
      .option('--bind [name]', 'bind the browser, so that the Playwright dashboard and other Playwright clients can connect to it. The optional name is the name of the browser for these clients, it defaults to the name of the MCP client.')
      .option('--blocked-origins <origins>', 'semicolon-separated list of origins to block the browser from requesting. Blocklist is evaluated before allowlist. If used without the allowlist, requests not matching the blocklist are still allowed.\nImportant: *does not* serve as a security boundary and *does not* affect redirects.', semicolonSeparatedList)
      .option('--block-service-workers', 'block service workers')
      .option('--browser <browser>', 'browser or chrome channel to use, possible values: chrome, firefox, webkit, msedge.')
      .option('--caps <caps>', 'comma-separated list of additional capabilities to enable, possible values: config, devtools, network, pdf, storage, testing, vision.', commaSeparatedList)
      .option('--cdp-endpoint <endpoint>', 'CDP endpoint to connect to. Also a URL such as remote-debugging://chrome, or extension://chrome/Default to connect to a browser profile with the Playwright Extension.')
      .option('--cdp-is-local', 'the CDP browser shares the server\'s file system. Enables file uploads by path, including files of 50 MB or more. Set only when the browser and server can access the same paths.')
      .option('--cdp-header <headers...>', 'CDP headers to send with the connect request, multiple can be specified.', headerParser)
      .option('--cdp-timeout <timeout>', 'timeout in milliseconds for connecting to CDP endpoint, defaults to 30000ms', numberParser)
      .option('--close-tabs-on-disconnect', 'only with --extension: close the tabs of the session when the client disconnects, also the tabs that the user picked for it.')
      .option('--codegen <lang>', `specify the language to use for code generation, possible values: "typescript", "python", "java", "csharp", "none". Default is "${defaultCodegenLanguage}".`, enumParser.bind(null, '--codegen', ['none', 'typescript', 'python', 'java', 'csharp']))
      .option('--config <path>', 'path to the configuration file.')
      .option('--console-level <level>', 'level of console messages to return: "error", "warning", "info", "debug". Each level includes the messages of more severe levels.', enumParser.bind(null, '--console-level', ['error', 'warning', 'info', 'debug']))
      .option('--device <device>', 'device to emulate, for example: "iPhone 15"')
      .option('--mobile', 'emulate a generic mobile device (Pixel 10 for Chromium, iPhone 17 for WebKit). Mobile pages are usually lighter, which saves tokens. Cannot be combined with --device.')
      .option('--executable-path <path>', 'path to the browser executable.')
      .option('--extension', 'Connect to a running browser instance (Edge/Chrome only). Requires the "Playwright Extension" to be installed.')
      .option('--endpoint <endpoint>', 'Bound browser endpoint to connect to.')
      .option('--file-paths <mode>', 'how file paths are rendered in tool results, "relative" to the workspace root or "absolute". Default is "relative".', enumParser.bind(null, '--file-paths', ['relative', 'absolute']))
      .option('--grant-permissions <permissions...>', 'List of permissions to grant to the browser context, for example "geolocation", "clipboard-read", "clipboard-write".', commaSeparatedList)
      .option('--headless', 'run browser in headless mode, headed by default')
      .option('--host <host>', 'host to bind server to. Default is localhost. Use 0.0.0.0 to bind to all interfaces.')
      .option('--idle-timeout <timeout>', 'close the browser after this many milliseconds without a completed tool call, the next tool call relaunches it. Defaults to one hour for headless browsers, never for headed ones, 0 disables.', numberParser)
      .option('--ignore-https-errors', 'ignore https errors')
      .option('--ignore-roots', 'do not ask the client for its workspace roots, use the current working directory as the workspace root instead. Use this with clients that advertise roots, but can not answer the roots request.')
      .option('--init-page <path...>', 'path to TypeScript file to evaluate on Playwright page object')
      .option('--init-script <path...>', 'path to JavaScript file to add as an initialization script. The script will be evaluated in every page before any of the page\'s scripts. Can be specified multiple times.')
      .option('--isolated', 'keep the browser profile in memory, do not save it to disk.')
      .option('--image-responses <mode>', 'whether to send image responses to the client. Can be "allow", "omit" or "only". With "only", a response that carries an image consists of the image parts alone, without the text part. Defaults to "allow".', enumParser.bind(null, '--image-responses', ['allow', 'omit', 'only']))
      .option('--no-sandbox', 'disable the sandbox for all process types that are normally sandboxed.')
      .option('--background', 'launch Chromium in the background; with --extension, do not activate controlled tabs or focus the browser window.')
      .option('--no-tab-group', 'do not group controlled tabs when using --extension.')
      .option('--session-name <name>', 'name of the session. With --extension, it is the title of the tab group for controlled tabs.')
      .option('--resume-session', 'only with --extension and a token: resume the only free gray tab group with the title given by --session-name, otherwise start with a blank tab.')
      .option('--session-color <color>', 'color of the session: blue, red, yellow, green, pink, purple, cyan or orange. With --extension, it is the color of the tab group for controlled tabs.')
      .option('--no-webmcp', 'do not collect or expose the tools that a page registers through the WebMCP API.')
      .option('--output-dir <path>', 'path to the directory for automatically named output files, for example a screenshot taken without an explicit file name. Files with an explicit name are resolved against the workspace root instead and are not affected by this option.')
      .option('--output-max-size <bytes>', 'Threshold for evicting old output files, in bytes.', numberParser)
      .option('--port <port>', 'port to listen on for SSE transport.')
      .option('--profile-dir-name <name>', 'name of the profile directory in the user data dir to connect to with --extension, for example "Profile 1". Defaults to "Default".')
      .option('--proxy-bypass <bypass>', 'comma-separated domains to bypass proxy, for example ".com,chromium.org,.domain.com"')
      .option('--proxy-server <proxy>', 'specify proxy server, for example "http://myproxy:3128", "http://user:password@myproxy:3128" or "socks5://myproxy:8080"')
      .option('--redact-url-params <names>', 'comma-separated list of URL query and fragment parameter names, for example "access_token,code", whose values are replaced with <redacted> in the tool responses.', commaSeparatedList)
      .addOption(new ProgramOption('--remote-header <headers...>', 'headers to send with the remote endpoint connect request, multiple can be specified.').argParser(headerParser).hideHelp())
      .option('--sandbox', 'enable the sandbox for all process types that are normally not sandboxed.')
      .option('--save-session', 'Whether to save the Playwright MCP session into the output directory.')
      .option('--secrets <path>', 'path to a file containing secrets in the dotenv format', dotenvFileLoader)
      .option('--shared-browser-context', 'reuse the same browser context between all connected HTTP clients.')
      .option('--show-sensitive-headers', 'show Cookie, Set-Cookie, Authorization and Proxy-Authorization values in error call logs, which are redacted by default. Configured secrets are still redacted.')
      .option('--snapshot-boxes', 'include each element\'s bounding box as [box=x,y,width,height] in snapshots. Coordinates are viewport-relative, in CSS pixels.')
      .option('--snapshot-mode <mode>', 'when taking snapshots for responses, specifies the mode to use. Can be "full" or "none". Default is "full".')
      .option('--storage-state <path>', 'path to the storage state file for isolated sessions.')
      .option('--test-id-attribute <attribute>', 'specify the attribute to use for test ids, defaults to "data-testid"')
      .option('--timeout-action <timeout>', 'specify action timeout in milliseconds, defaults to 5000ms', numberParser)
      .option('--timeout-navigation <timeout>', 'specify navigation timeout in milliseconds, defaults to 60000ms', numberParser)
      .option('--timeout-settle <timeout>', 'how long to wait after each action for triggered work to settle, in milliseconds, defaults to 500ms', numberParser)
      .option('--user-agent <ua string>', 'specify user agent string')
      .option('--user-data-dir <path>', 'path to the user data directory. If not specified, a temporary directory will be created.')
      .option('--viewport-size <size>', 'specify browser viewport size in pixels, for example "1280x720"', resolutionParser.bind(null, '--viewport-size'))
      .addOption(new ProgramOption('--vision', 'Legacy option, use --caps=vision instead').hideHelp())
      .action(async options => {
        setupExitWatchdog();

        if (options.vision) {
          // eslint-disable-next-line no-console
          console.error('The --vision option is deprecated, use --caps=vision instead');
          options.caps ??= [];
          options.caps.push('vision');
        }

        if (options.caps?.includes('tracing'))
          options.caps.push('devtools');

        const config = await resolveCLIConfigForMCP(options);
        const tools = filteredTools(config);
        const useSharedBrowser = config.sharedBrowserContext || config.browser.isolated;
        let sharedBrowser: SharedBrowser | undefined;
        const bindTitleCounts = new Map<string, number>();

        const numberedBindOptions = (clientInfo: ClientInfo): BindOptions | undefined => {
          const bindOptions = bindOptionsFromConfig(config, clientInfo);
          if (!bindOptions)
            return undefined;
          const count = (bindTitleCounts.get(bindOptions.title) ?? 0) + 1;
          bindTitleCounts.set(bindOptions.title, count);
          return count > 1 ? { ...bindOptions, title: `${bindOptions.title} (${count})` } : bindOptions;
        };

        const acquireSharedBrowser = async (clientInfo: ClientInfo): Promise<BrowserWithInfo & { shared: SharedBrowser }> => {
          if (!sharedBrowser) {
            const shared: SharedBrowser = { promise: createBrowserWithInfo(config, clientInfo, options, bindOptionsFromConfig(config, clientInfo)), clients: 0 };
            const forget = () => {
              if (sharedBrowser === shared)
                sharedBrowser = undefined;
            };
            void shared.promise.then(info => info.browser.once('disconnected', forget), forget);
            sharedBrowser = shared;
          }
          const shared = sharedBrowser;
          ++shared.clients;
          try {
            return { ...await shared.promise, shared };
          } catch (error) {
            --shared.clients;
            throw error;
          }
        };

        const releaseSharedBrowser = (shared: SharedBrowser): boolean => {
          if (--shared.clients)
            return false;
          if (sharedBrowser === shared)
            sharedBrowser = undefined;
          return true;
        };

        const factory: mcpServer.ServerBackendFactory = {
          name: 'Playwright',
          nameInConfig: 'playwright',
          version,
          toolSchemas: tools.map(tool => tool.schema),
          ignoreRoots: config.ignoreRoots,
          create: async (clientInfo: ClientInfo) => {
            if (!useSharedBrowser) {
              const { browser, idleTimer } = await createBrowserWithInfo(config, clientInfo, options, numberedBindOptions(clientInfo));
              const browserContext = browser.contexts()[0];
              return new BrowserBackend(config, browserContext, tools, {
                idleTimer,
                dispose: () => closeBrowser(browser, browserContext),
              });
            }

            const { shared, browser, ownership, idleTimer } = await acquireSharedBrowser(clientInfo);
            try {
              if (!config.browser.isolated) {
                const browserContext = browser.contexts()[0];
                return new BrowserBackend(config, browserContext, tools, {
                  idleTimer,
                  dispose: async () => {
                    if (releaseSharedBrowser(shared))
                      await closeBrowser(browser, browserContext);
                  },
                });
              }

              const browserContext = await browser.newContext(config.browser.contextOptions);
              // Each isolated client owns a context in the shared browser, so it has its own idle timer.
              // Otherwise an idle client keeps its context open while other clients are active.
              const clientIdleTimer = createIdleTimer(config, ownership, () => browserContext.close().catch(() => { }));
              return new BrowserBackend(config, browserContext, tools, {
                idleTimer: clientIdleTimer,
                dispose: async () => {
                  clientIdleTimer?.dispose();
                  const last = releaseSharedBrowser(shared);
                  testDebug('close context');
                  await browserContext.close().catch(() => { });
                  if (last)
                    await closeBrowser(browser);
                },
              });
            } catch (error) {
              // The dispose callback never runs for a failed create.
              if (releaseSharedBrowser(shared))
                await closeBrowser(browser);
              throw error;
            }
          },
        };
        await mcpServer.start(factory, config.server);
      });
}

type SharedBrowser = {
  promise: Promise<BrowserWithInfo>;
  clients: number;
};

async function closeBrowser(browser: playwright.Browser, browserContext?: playwright.BrowserContext) {
  testDebug('close browser');
  await browserContext?.close().catch(() => { });
  await browser.close().catch(() => { });
}
