#!/usr/bin/env deno run --allow-all
import { Command } from "https://deno.land/x/cliffy@v1.0.0-rc.4/command/mod.ts";
import { TextLineStream } from "https://deno.land/std/streams/text_line_stream.ts";
import * as toml from "jsr:@std/toml";
import Task from "https://esm.sh/data.task";
import LogseqPage from "./libs/logseq-page.js";
import { renderHierarchy } from "./libs/page-hierarchy.js";
import { selectRecipe } from "./libs/page-recipe.js";
import { collectTasks, collectBlocks, digestOf, filterTasks, findBySha, flattenNodes, flattenTasks, MANNERS, needsForce, openDescendants, pageAudience, parseMarkerArg, parsePriorityArg, planAdd, planClear, planReplace, renderLine, renderTask, rewriteMarker, rewritePriority, scopeUnits, sha6 } from "./libs/page-blocks.js";
import { parsePageLimit, touchedPages, renderTouchedPages } from "./libs/page-touch.js";
import { buildIndex, identifyFromIndex, listPages, pagesWithProp, parsePreamble, parsePropList, scanReferences, searchPages } from "./libs/file-index.js";

import { join, normalize, dirname } from "./libs/fs-path.js";

const HOME = Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE");
const NOTE_CONFIG = normalize(Deno.env.get("NOTE_CONFIG") ?? join(HOME, '.config', 'nt', 'config.toml'));
const LOGSEQ_REPO = Deno.env.get('LOGSEQ_REPO');
const LOGSEQ_ENDPOINT = Deno.env.get('LOGSEQ_ENDPOINT');
const LOGSEQ_API_SERVER_TOKEN = Deno.env.get('LOGSEQ_API_SERVER_TOKEN');
const LOGSEQ_TOKEN = Deno.env.get('LOGSEQ_TOKEN');
const NT_BACKEND = Deno.env.get('NT_BACKEND');

class Guidance extends Error {
  constructor(message) {
    super(message);
    this.name = "Guidance";
    this.stack = `${this.name}: ${message}`;
  }

  toString(){
    return this.message;
  }
}

function explain(message, cause){
  return cause instanceof Guidance ? cause : new Error(message, {cause});
}

function tskConfig(path){
  function expandLogseq(logseq){
    const configLogseq = logseq ?? {};
    const backend = NT_BACKEND ?? configLogseq.backend ?? "auto";
    if (!['file', 'api', 'auto'].includes(backend)) {
      throw new Guidance(`Invalid backend ${JSON.stringify(backend)}. Expected "file", "api", or "auto".`);
    }
    const token = LOGSEQ_API_SERVER_TOKEN ?? LOGSEQ_TOKEN ?? configLogseq.token ?? null;
    if (!token && backend === 'api') {
      throw new Guidance("The Logseq `token` must be set.");
    }
    const configuredRepo = (LOGSEQ_REPO ?? configLogseq.repo)?.replace("~", HOME);
    const repo = configuredRepo ? normalize(configuredRepo) : configuredRepo;
    if (!repo) {
      throw new Guidance("The Logseq `repo` must be set.");
    }
    const endpoint = LOGSEQ_ENDPOINT ?? configLogseq.endpoint ?? "http://127.0.0.1:12315/api";
    if (!endpoint) {
      throw new Guidance("The Logseq `endpoint` must be set.");
    }
    try {
      const url = new URL(endpoint);
      if (!['http:', 'https:'].includes(url.protocol)) {
        throw new Error('Unsupported protocol');
      }
    } catch {
      const source = LOGSEQ_ENDPOINT != null ? 'LOGSEQ_ENDPOINT' : 'logseq.endpoint';
      throw new Guidance(`Invalid ${source}: ${JSON.stringify(endpoint)}. Expected an HTTP(S) URL, such as http://127.0.0.1:12315/api.`);
    }
    return {...configLogseq, endpoint, token, repo, backend};
  }
  function expandConfig(config){
    const logseq = expandLogseq(config?.logseq ?? {});
    return { ...config, logseq };
  }
  return new Task(async function(reject, resolve){
    try {
      const file = await exists(path);
      if (file) {
        const text = await Deno.readTextFile(file);
        const config = expandConfig(toml.parse(text));
        resolve(config);
      } else { //config not required
        resolve(expandConfig(null));
      }
    } catch (cause) {
      reject(explain(`Problem reading config at ${path}.`, cause));
    }
  });
}

const comp = (...fns) => (...args) =>
  fns.reduceRight((acc, fn, i) =>
    i === fns.length - 1 ? fn(...acc) : fn(acc),
  args);

function promise(tsk){
  return new Promise(function(resolve, reject){
    tsk.fork(reject, resolve);
  });
}

const loadConfig = comp(promise, tskConfig);

function println(lines){
  const lns = Array.isArray(lines) ? lines : lines == null ? [] : [lines];
  lns.forEach(line => console.log(line))
}

function abort(error){
  if (error) {
    console.error(error instanceof Guidance ? String(error) : error);
  }
  Deno.exit(error ? 1 : 0);
}

const config = await loadConfig(NOTE_CONFIG).catch(abort);

// Tier 1-3 commands use the file backend when this is true; Tier 4
// (query/post/wipe/update) always needs the API and is reached only
// under api/auto. Default backend is auto (expandLogseq).
function useFileBackend(){
  return config.logseq.backend === 'file' || config.logseq.backend === 'auto';
}

function guidanceRequiresApi(command){
  return new Guidance(`${command} requires the Logseq HTTP API, but NT_BACKEND=${config.logseq.backend} is in effect. Re-run with NT_BACKEND=api or NT_BACKEND=auto (Logseq open, Developer Mode, token set).`);
}

function take(n){
  return n == null ? xs => xs : function(xs){
    return xs.slice(0, n);
  };
}

function all (tasks) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return Task.of([]);
  }

  return new Task((reject, resolve) => {
    const results = new Array(tasks.length);
    let completed = 0;
    let hasRejected = false;
    const cleanups = [];

    // Handle individual task completion
    const handleComplete = (index, result) => {
      if (hasRejected) return;

      results[index] = result;
      completed++;

      if (completed === tasks.length) {
        resolve(results);
      }
    };

    // Handle individual task rejection
    const handleReject = (error) => {
      if (hasRejected) return;

      hasRejected = true;
      reject(error);

      // Clean up all remaining tasks
      cleanups.forEach(cleanup => cleanup && cleanup());
    };

    // Fork all tasks
    tasks.forEach((task, index) => {
      const cleanup = task.fork(
        (error) => handleReject(error),
        (result) => handleComplete(index, result)
      );
      cleanups.push(cleanup);
    });

    // Return cleanup function
    return () => {
      hasRejected = true;
      cleanups.forEach(cleanup => cleanup && cleanup());
    };
  });
};

function juxt(...fns){
  return function(x){
    return Task.all(fns.reduce(function(memo, f){
      memo.push(f(x));
      return memo;
    }, []));
  }
}

Task.all = all;
Task.juxt = juxt;

function fmt({format}){
  return function(results){
    if (format === "json") {
      return results ? JSON.stringify(results, null, 2) : null;
    } else {
      return results;
    }
  }
}

function toInt(s) {
  try {
    return typeof s === 'string' && /^-?\d+$/.test(s) ? Number(s) : null
  } catch {
    return null;
  }
}

function getLogger(debug = false) {
  return debug ? console : { log: () => null };
}

function tskNormalizedName(name){
  return tskLogseq('logseq.Editor.getPage', [toInt(name) || name]).map(page => page?.originalName);
}

const getNormalizedName = comp(promise, tskNormalizedName);

function tskJournalDay(name){
  return tskLogseq('logseq.Editor.getPage', [name]).map(function(page){
    if (!page) return false;
    const { journalDay } = page;
    return journalDay;
  });
}

const journalDay = comp(promise, tskJournalDay);

async function exists(path){
  try {
    await Deno.stat(path);
    return path
  } catch {
    return null;
  }
}

function encode(name){
  return name ?
    encodeURIComponent(name).
      replaceAll("%20", " ").
      replaceAll("%2C", ",").
      replaceAll(/\./g, "%2E") :
    null;
}

function datestamp(dt = new Date()){
  return dt.toISOString().slice(0, 10);
}

function isDatestamp(str) {
  return /^\d{4}-\d{2}-\d{2}$/.test(str);
}

function withWeekday(ymd) {
  const d = new Date(ymd);
  const day = d.toLocaleDateString('en-US', { weekday: 'long' });
  return `${ymd} ${day}`;
}

function formatYYYYMMDD(n) {
  const s = String(n).padStart(8, '0')
  return s.slice(0, 4) + '_' + s.slice(4, 6) + '_' + s.slice(6, 8)
}

async function getFilePath(day, name){
  try {
    return await promise(tskPath(name));
  } catch {
    const where = day ? "journals" : "pages";
    const normalized = day ? formatYYYYMMDD(day) : encode(name.trim());
    return join(config.logseq.repo, where, `${normalized}.md`);
  }
}

function tskGetJournalPage(datestamp){
  return new Task(function(reject, resolve){
    const arg = datestamp.split(' ')?.[0].replaceAll("-", "");
    qry(`[:find (pull ?p [*]) :where [?p :block/journal-day $1]]`, arg).fork(reject, function(result){
      const obj = result?.[0]?.[0] || {};
      resolve(obj["journal?"] ? obj["original-name"] : null);
    });
  });
}

const getJournalPage = comp(promise, tskGetJournalPage);

let fileIndexPromise;
function tskFileIndex(){
  return new Task(async function(reject, resolve){
    try {
      fileIndexPromise ??= buildIndex(config.logseq.repo);
      resolve(await fileIndexPromise);
    } catch (ex) {
      reject(ex);
    }
  });
}

function tskIdentifyFile(given){
  return tskFileIndex().map(index => identifyFromIndex(index, given));
}

function tskIdentify(given){
  // File backend frees identify() (see useFileBackend).
  if (given && useFileBackend()) {
    return tskIdentifyFile(given);
  }
  return given ? new Task(async function(reject, resolve){
    try {
      const journal = given.match(/(\d{4})-?(\d{2})-?(\d{2})(?!\d)/);
      const normalized = await getNormalizedName(given) || (journal ? await getJournalPage(given) : null);
      const alias = normalized ? await aka(normalized) : null;
      const name = alias || normalized || given;
      const day = journal ? parseInt(journal[1] + journal[2] + journal[3]) : await journalDay(name);
      const path = name ? await getFilePath(day, name) : null;
      const identifiers = { given, day, normalized, name, alias, path };
      //console.log({identifiers})
      resolve(identifiers);

    } catch (ex) {
      reject(ex);
    }
  }) : Task.rejected(new Error('Page name is required'));
}

const identify = comp(promise, tskIdentify);

function tskLogseq(method, args){
  return new Task(async function(reject, resolve){
    try {
      if (config.logseq.backend === 'file') {
        throw guidanceRequiresApi(method);
      }
      if (!config.logseq.token) {
        throw new Guidance(`${method} requires the Logseq HTTP API token, which is not set. Set LOGSEQ_TOKEN (or [logseq] token) with NT_BACKEND=api/auto, or use NT_BACKEND=file for read workflows.`);
      }
      const payload = { method }
      if (args) {
        payload.args = args
      }

      const response = await fetch(config.logseq.endpoint, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${config.logseq.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      })

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const result = await response.json();

      if (result?.error) {
        throw new Error(result.error);
      }

      resolve(result);

    } catch (ex) {
      // Unreachable endpoint (e.g. Logseq closed under auto/api) should
      // read as one guidance line, not a fetch stack trace.
      reject(ex instanceof TypeError && !ex?.message?.startsWith('HTTP ')
        ? new Guidance(`Could not reach the Logseq HTTP API at ${config.logseq.endpoint}. Is Logseq open with Developer Mode and the HTTP API enabled? (Read commands work without it under NT_BACKEND=file/auto.)`)
        : ex);
    }
  });
}

const callLogseq = comp(promise, tskLogseq);

function tskPath(name){
  return name ?  tskLogseq('logseq.Editor.getPage', [name]).chain(function(result){
    const id = result?.file?.id;
    return id ? qry("[:find (pull ?fid [:file/path :file/name]) :in $ ?fid]", id) : Task.rejected(new Error(`Cannot find file id for "${name}".`));
  }).map((result) => result?.[0]?.[0]?.path).map(file => join(config.logseq.repo, file)) : Task.of(null);
}

function qryPrerequisites(name){
  return new Task(function(reject, resolve){
    qry(`[:find (pull ?p [:block/properties :block/original-name]) :where [?p :block/original-name "$1"]]`, name).fork(reject, function(results){
      resolve(results?.[0]?.[0]?.properties?.prerequisites || []);
    });
  });
}

function qryPrerequisitesFile(name){
  return tskFileIndex().map(index => {
    const entry = index.byName.get(name.toLowerCase());
    return parsePropList(entry?.properties?.prerequisites);
  });
}

function tskPrerequisites(name){
  return name ? new Task(async function(reject, resolve){
    const seen = new Set();
    const result = [];

    async function dfs(given) {
      const { name } = await identify(given);
      if (!name) return;

      if (seen.has(name)) return;          // dedupe + short-circuit

      seen.add(name);
      result.push(name);                   // keep "first name comes up top" order

      const prereqs = useFileBackend()
        ? await promise(qryPrerequisitesFile(name))
        : await promise(qryPrerequisites(name));
      for (const prereqName of prereqs) {
        await dfs(prereqName);             // nesting until leaf nodes
      }
    }

    try {
      await dfs(name);
    } catch (ex) {
      reject(ex);
    }
    resolve(result);
  }) : Task.of(null);
}

// Helper function to call wipe command logic
function tskWipe(pageName, options) {
  const logger = getLogger(options.debug || false);
  return new Task(async function(reject, resolve) {
    logger.log(`Wiping content from page '${pageName}'...`);

    try {
      if (!pageName) {
        throw new Error("Page name must be specified");
      }

      // Check if page exists
      const pageCheck = await callLogseq('logseq.Editor.getPage', [pageName]);

      if (!pageCheck || !pageCheck.uuid) {
        // Page doesn't exist, no need to wipe
        resolve({ deletedCount: 0, propertiesCount: 0, alreadyEmpty: true });
        return;
      }

      const pageUuid = pageCheck.uuid;
      logger.log(`Page exists with UUID: ${pageUuid}`);

      // Get all page blocks
      const blocks = await callLogseq('logseq.Editor.getPageBlocksTree', [pageName]);

      if (!blocks || blocks.length === 0) {
        resolve({ deletedCount: 0, propertiesCount: 0, alreadyEmpty: true });
        return;
      }

      // Find blocks to delete (those without meaningful properties)
      const blocksToDelete = [];
      const propertiesBlocksFound = [];

      for (const block of blocks) {
        let hasRealProperties = false;

        if (block.properties && typeof block.properties === 'object' && Object.keys(block.properties).length > 0) {
          if (block.content !== "" && block.content !== null) {
            hasRealProperties = true;
          }
        }

        if (hasRealProperties) {
          propertiesBlocksFound.push(block);
          logger.log(`Found properties block, keeping: ${block.uuid}`);
        } else {
          blocksToDelete.push(block);
          logger.log(`Marked for deletion: ${block.uuid} - content: '${block.content}'`);
        }
      }

      if (blocksToDelete.length === 0) {
        resolve({ deletedCount: 0, propertiesCount: propertiesBlocksFound.length, alreadyEmpty: true });
        return;
      }

      logger.log(`Found ${blocksToDelete.length} blocks to delete`);
      logger.log(`Found ${propertiesBlocksFound.length} properties blocks to keep`);

      // Delete each non-property block
      let deletedCount = 0;
      for (const block of blocksToDelete) {
        logger.log(`Deleting block: ${block.uuid}`);

        try {
          const deleteResponse = await callLogseq('logseq.Editor.removeBlock', [block.uuid]);

          if (deleteResponse === null) {
            deletedCount++;
            logger.log(`Deleted block: ${block.uuid}`);
          } else {
            logger.log(`Failed to delete block: ${block.uuid}`);
          }
        } catch (error) {
          logger.log(`Failed to delete block: ${block.uuid} - ${error.message}`);
        }
      }

      const result = {
        deletedCount,
        propertiesCount: propertiesBlocksFound.length,
        totalCount: blocksToDelete.length,
        alreadyEmpty: false
      };

      logger.log(`Wiped ${deletedCount} content blocks from page '${pageName}' (preserved ${propertiesBlocksFound.length} property blocks)`);

      resolve(result);

    } catch (error) {
      reject(error);
    }
  });
}

const wipeCommand = comp(promise, tskWipe);

function pipeable(g){
  return async function (options, ...args){
    const f = g(options);
    await incoming(async function(arg){
      await promise(f(arg, ...args).map(fmt(options))).catch(abort).then(println);
    }, async function(){
      await promise(f(...args).map(fmt(options))).catch(abort).then(println);
    });
  }
}

const nonBlankLines = {
  transform: (line, c) => line.trim() && c.enqueue(line)
}

async function incoming(one, only) {
  if (Deno.isatty(Deno.stdin.rid)) {   // If stdin is a TTY, no piping is happening
    await only();
    return;
  }

  const streamed = Deno.stdin.readable
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new TextLineStream())
    .pipeThrough(new TransformStream(nonBlankLines));

  let received = false;
  try {
    for await (const line of streamed) {
      await one(line);
      received = true;
    }
  } finally {
    if (!received) {
      await only();
    }
  }
}

function normalizeSeparator(parts){
  return (parts.join("\n").trim() + "\n").split("\n");
}

function wikified(value) {
  return value.includes(' ') ? `[[${value}]]` : value;
}

async function prop(options) {
  const props = /^([^\s:]+):: (.+)/;
  const consolidatedAdds = {};
  const consolidatedRemoves = {};
  const processedKeys = new Set();

  // Gather and consolidate additions
  if(options.add && Array.isArray(options.add)){
    for(const add of options.add){
      const [key, value] = add.split("=");
      if(key && value) {
        if(!consolidatedAdds[key]) consolidatedAdds[key] = [];
        consolidatedAdds[key].push(value);
      }
    }
  }

  // Gather and consolidate removals
  if(options.remove && Array.isArray(options.remove)){
    for(const remove of options.remove){
      const [key, value] = remove.split("=");
      if(key && value) {
        if(!consolidatedRemoves[key]) consolidatedRemoves[key] = [];
        consolidatedRemoves[key].push(value);
      }
    }
  }

  const input = await new Response(Deno.stdin.readable).text();
  const lines = input.split('\n');
  const output = [];

  // First, output heading line if there is one
  let lineIndex = 0;
  if (lines[0] && lines[0].startsWith('#')) {
    output.push(lines[0]);
    lineIndex = 1;
  }

  // Skip any empty lines after heading
  while (lineIndex < lines.length && lines[lineIndex].trim() === '') {
    output.push(lines[lineIndex]);
    lineIndex++;
  }

  // Process property lines
  while (lineIndex < lines.length) {
    const line = lines[lineIndex];
    const m = line.match(props);

    if (m) {
      // Process property line
      const [, key, values] = m;
      processedKeys.add(key);

      // Apply removals
      let currentValues = values.split(', ').filter(v => v.trim());
      if (consolidatedRemoves[key]) {
        currentValues = currentValues.filter(v => !consolidatedRemoves[key].includes(v));
      }

      // Apply additions (deduplicate)
      if (consolidatedAdds[key]) {
        for (const value of consolidatedAdds[key]) {
          if (!currentValues.includes(value)) {
            currentValues.push(wikified(value));
          }
        }
      }

      // Output modified property line if we still have values
      if (currentValues.length > 0) {
        const formattedValues = currentValues.map(wikified);
        output.push(`${key}:: ${currentValues.join(', ')}`);
      }

      lineIndex++;
    } else {
      // We've reached the end of properties
      break;
    }
  }

  // Output unprocessed add operations as new properties
  for (const [key, values] of Object.entries(consolidatedAdds)) {
    if (!processedKeys.has(key)) {
      const formattedValues = values.map(wikified);
      output.push(`${key}:: ${formattedValues.join(', ')}`);
      processedKeys.add(key);
    }
  }

  // Skip any empty lines between properties and content
  while (lineIndex < lines.length && lines[lineIndex].trim() === '') {
    output.push(lines[lineIndex]);
    lineIndex++;
  }

  // Output rest of content unchanged
  while (lineIndex < lines.length) {
    output.push(lines[lineIndex]);
    lineIndex++;
  }

  console.log(output.join('\n'));
}

function tskGetPage(given, options) {
  const {keep, fixed, withProps} = LogseqPage.selects(options, config);
  return given ? new Task(async function(reject, resolve){
    try {
      const {name, path} = await identify(given);

      if (!name) {
        resolve(null);
        return;
      }

      if (options.format === 'md' && keep == null) {
        const found = await exists(path);
        if (!found) {
          resolve(null);
          return;
        }

        const content = (await Deno.readTextFile(path)).replace(/\s+$/, '');
        resolve(content);
        return;
      }

      if (useFileBackend()) {
        const found = await exists(path);
        if (!found) {
          resolve(null);
          return;
        }
        const parsed = LogseqPage.parse(await Deno.readTextFile(path));
        const content = options.format === 'md'
          ? LogseqPage.stringify(parsed, keep, fixed, withProps)
          : LogseqPage.selectBlocks(parsed, keep, fixed, withProps);
        resolve(content);
        return;
      }

      const blocks = (await callLogseq('logseq.Editor.getPageBlocksTree', [name])) || [];
      const content = options.format === "md" ? LogseqPage.stringify(blocks, keep, fixed, withProps) : blocks;

      resolve(content);

    } catch (ex) {
      reject(ex);
    }
  }) : Task.of(null);
}

function page(options){
  return function(given){
    return given ? tskNamed(given, options).
      chain(Task.juxt(Task.of, name => tskGetPage(name, options))).
      chain(([name, content]) => {
        if (!(options.hierarchy || options.denseHierarchy) || options.format !== 'md' || content == null) return Task.of([name, content]);
        if (useFileBackend()) {
          return tskFileIndex().map(index => {
            const names = index.entries.map(entry => entry.originalName);
            const descriptions = Object.fromEntries(index.entries.map(entry => [
              entry.originalName.toLowerCase(), entry.properties.description
            ]));
            const hierarchy = renderHierarchy(name, names, descriptions, options.denseHierarchy);
            return [name, hierarchy ? `${content}\n\n${hierarchy}` : content];
          });
        }
        return qry('[:find (pull ?p [:block/original-name :block/properties-text-values]) :where [?p :block/name]]')
          .map(results => {
            const pages = results.map(([p]) => p).filter(p => p['original-name']);
            const descriptions = Object.fromEntries(pages.map(p => [
              p['original-name'].toLowerCase(), p['properties-text-values']?.description
            ]));
            const hierarchy = renderHierarchy(name, pages.map(p => p['original-name']), descriptions, options.denseHierarchy);
            return [name, hierarchy ? `${content}\n\n${hierarchy}` : content];
          });
      }).
      map(fmtBody(options)) : Task.of(null);
  }
}

function recipe(options) {
  return given => given ? tskGetPage(given, { format: 'md' })
    .map(content => selectRecipe(content ?? '', options)) : Task.of(null);
}

// The shared addressing core (specs/tasks.md). `tasks` and `blocks` are
// two projections of one address layer: same collection walk of the
// parsed block tree, same audience rules, same sha/collision contract,
// same atomic-write contract, same ls/get/add grammar. A view differs
// only by its table below: what counts as an entry, which property
// carries the page default, and which verbs exist at all (D11 — state
// verbs simply aren't in the blocks table; no bespoke refusals).
const ADDRESS_VIEWS = {
  tasks: {
    async collect(tree) { const { tasks, all } = await collectTasks(tree); return { entries: tasks, all }; },
    accessProp: 'task-access',
    verbList: 'ls, get, set, unset, priority, add, replace, rm, or clear',
    stateVerbs: true,
    markerFilter: true,
    addPrefix: '- TODO ',
    addNoun: 'summary',
    flat: flattenTasks,
    scopeUnits: scopeUnits,
  },
  blocks: {
    collect: collectBlocks,
    accessProp: 'blocks-access',
    verbList: 'ls, get, add, replace, or rm',
    stateVerbs: false,
    markerFilter: false,
    addPrefix: '- ',
    addNoun: 'text',
    flat: flattenNodes,
    scopeUnits: (node) => node.children.filter(n => n.text || n.marker),
  },
};

function address(view) {
  const spec = ADDRESS_VIEWS[view];
  return function(options) {
    return function(given, operation = 'ls', ...args) {
      if (!given) return Task.rejected(new Guidance(`nt ${view} needs a page term (e.g. nt ${view} "Factory"), or pipe the page on stdin.`));
      // Detached pages: the page arrives as { content } (piped stdin)
      // instead of a term to locate. Reads run on the parsed tree; no
      // graph lookup, no file touched. CQS: queries print their
      // results, commands print the modified page (D20).
      const detached = typeof given === 'object';
      // Contract (specs/tasks.md): success exits 0, side effects silent;
      // any problem exits 1 and states the issue on stdout.
      return new Task(async function(reject, resolve) {
        const prefix = `nt ${view}:`;
        const fail = ex => {
          Deno.exitCode = 1;
          resolve([`${prefix} ${String(ex?.message ?? ex).replace(new RegExp(`^${prefix}\s*`), '')}`.trim()]);
        };
        try {
          let tree;
          if (detached) {
            tree = LogseqPage.parse(given.content);
          } else {
            const name = await promise(tskNamed(given));
            tree = name ? await promise(tskGetPage(name, { format: 'tree' })) : null;
            if (!tree) return fail(`no page matching "${given}".`);
          }
          const { entries, all } = await spec.collect(tree);
          const audience = options.all ? 'all'
            : options.agent ? 'agent'
            : options.human ? 'human'
            : pageAudience(tree, spec.accessProp);
          const plain = !!options.plain;
          const json = options.format === 'json';
          const visible = filterTasks(entries, audience);
          const one = (n) => options.flat ? [renderLine(n, { plain })] : renderTask(n, { plain });
          const record = (n) => ({ sha: n.sha, marker: n.marker, text: n.text, lines: one(n) });
          const resolveRecords = (units, single = false) => resolve(
            json ? (single ? record(units) : units.map(record))
              : (single ? renderTask(units, { plain }) : units.flatMap(one)));

          if (operation === 'ls') {
            // Order of operations (D9/D14): scope → flatten → filter.
            const rest = [...args];
            const scopeArg = rest[0]?.startsWith('@') ? rest.shift() : null;
            let wanted = [];
            if (rest.length) {
              if (!spec.markerFilter) return fail(`unexpected ls argument "${rest[0]}".`);
              wanted = rest.map(parseMarkerArg);
            }
            let units;
            if (scopeArg) {
              const node = findBySha(filterTasks(all, audience), scopeArg); // scope addresses like get
              units = options.flat ? spec.flat(node.children) : spec.scopeUnits(node);
            } else {
              units = options.flat ? spec.flat(entries) : visible;
            }
            units = filterTasks(units, audience);
            if (wanted.length) units = units.filter(t => wanted.includes(t.marker));
            return resolveRecords(units);
          }

          if (operation === 'get') {
            return resolveRecords(findBySha(filterTasks(all, audience), args[0]), true);
          }

          if (operation === 'replace') {
            if (!detached && !useFileBackend()) return fail(guidanceRequiresApi(`${view} replace`));
            if (args.length < 2) return fail(`usage: nt ${view} "Page" replace @sha "new content…"`);
            const node = findBySha(all, args[0]); // addressing bypasses audience (D10)
            const { filePath, text: source, mtime } = await readSource();
            const plan = planReplace(source, node, args.slice(1).join(' '));
            if (plan === null) return fail(`@${node.sha} already says exactly that; nothing was replaced.`);
            // TOCTOU guard: abort if the file moved under us mid-plan
            if (filePath) {
              const now = (await Deno.stat(filePath)).mtime.getTime();
              if (now !== mtime) return fail('file changed under us; nothing was written.');
            }
            const newSha = await sha6(digestOf(plan.node));
            // detached: the page itself is the return (CQS), not the tag
            return commit(filePath, plan.text, [`@${newSha}`]); // the one verb that speaks: the handle moved
          }

          if (operation === 'add') {
            if (!detached && !useFileBackend()) return fail(guidanceRequiresApi(`${view} add`));
            if (!args.length) return fail(`usage: nt ${view} "Page" add "${spec.addNoun}" [@sha] [manner]`);
            const [content, ...rest] = args;
            const shaArgs = rest.filter(a => a.startsWith('@'));
            const mannerArgs = rest.filter(a => !a.startsWith('@'));
            if (shaArgs.length > 1) return fail('one @sha scope only.');
            if (mannerArgs.length > 1) return fail('one manner only.');
            if (rest.length !== shaArgs.length + mannerArgs.length) return fail(`unexpected add argument (only @sha and manner may follow the ${spec.addNoun}).`);
            const manner = mannerArgs[0] ?? 'append';

            if (!MANNERS.includes(manner)) return fail(`unknown manner "${manner}"; expected ${MANNERS.join(', ')}.`);
            if (!shaArgs.length && (manner === 'before' || manner === 'after')) return fail('before/after need a @sha parent (page-level add is the default append, or prepend).');
            const node = shaArgs.length ? findBySha(all, shaArgs[0]) : null; // placement bypasses audience (D10)
            const { filePath, text: source } = await readSource();
            const { text } = planAdd(source, node, manner, content, spec.addPrefix);
            return commit(filePath, text); // silent success (graph) / the modified page (detached)
          }

          if (operation === 'rm') {
            if (!detached && !useFileBackend()) return fail(guidanceRequiresApi(`${view} rm`));
            if (args.length !== 1 || !args[0]?.startsWith('@')) return fail(`usage: nt ${view} "Page" rm @sha [--force]`);
            const node = findBySha(all, args[0]); // addressing bypasses audience (D10)
            // children gate: a block is the sum of its subtree, so dropping
            // it drops them all; --force says you meant it.
            const kids = node.children.filter(n => n.text || n.marker || n.children.length);
            if (kids.length && !options.force) return fail(`@${node.sha} has ${kids.length} block${kids.length > 1 ? 's' : ''} beneath; --force removes them with it.`);
            const { filePath, text: source, mtime } = await readSource();
            const { text } = planClear(source, [node]); // whole extent, subtree and trailing blanks
            // TOCTOU guard: abort if the file moved under us mid-plan
            if (filePath) {
              const now = (await Deno.stat(filePath)).mtime.getTime();
              if (now !== mtime) return fail('file changed under us; nothing was written.');
            }
            return commit(filePath, text); // silent success (graph) / the modified page (detached)
          }

          if (spec.stateVerbs && (operation === 'set' || operation === 'unset')) {
            if (!detached && !useFileBackend()) return fail(guidanceRequiresApi(`${view} ${operation}`));
            const shas = operation === 'set' ? args.slice(1) : args;
            if (!shas.length) return fail(`usage: nt ${view} "Page" ${operation} ${operation === 'set' ? '<MARKER> ' : ''}@sha [@sha ...]`);
            const marker = operation === 'set' ? parseMarkerArg(args[0]) : null;
            const nodes = uniqueNodes(all, shas, fail);
            if (!nodes) return resolve([]);
            const noop = nodes.find(n => n.marker === marker);
            if (noop) return fail(`@${noop.sha} is already ${noop.marker ?? 'unmarked'}; nothing was written.`);
            // DONE is a claim of completion: refuse while tasks beneath
            // remain open (recursively) unless --force. CANCELED is
            // saying, not doing — ungated; open children ride.
            if (needsForce(marker) && !options.force) {
              const blockers = nodes.flatMap(n => openDescendants(n)
                .map(o => `${o.marker} @${o.sha} ${o.text}`.replace(/\s+/g, ' ').trim()));
              if (blockers.length) return fail([
                `${marker} needs the tasks beneath it at a terminus first; open:`,
                ...blockers.slice(0, 8).map(b => `  ${b}`),
                ...(blockers.length > 8 ? [`  … ${blockers.length - 8} more`] : []),
                'use --force to override.',
              ].join('\n'));
            }
            // All-or-nothing: rewrite every target in memory, touch the file once.
            const { filePath, text: source } = await readSource();
            let text = source;
            for (const node of nodes) ({ text } = rewriteMarker(text, node, marker));
            return commit(filePath, text); // exit 0 is the receipt (graph) / the page (detached)
          }

          if (spec.stateVerbs && operation === 'priority') {
            if (!detached && !useFileBackend()) return fail(guidanceRequiresApi(`${view} priority`));
            if (args.length < 2) return fail(`usage: nt ${view} "Page" priority <A|B|C|-> @sha [@sha ...]`);
            const priority = parsePriorityArg(args[0]);
            const nodes = uniqueNodes(all, args.slice(1), fail);
            if (!nodes) return resolve([]);
            const noop = nodes.find(n => n.priority === priority);
            if (noop) return fail(`@${noop.sha} already has${priority ? ` priority ${priority}` : ' no priority'}; nothing was written.`);
            const { filePath, text: source } = await readSource();
            let text = source;
            for (const node of nodes) ({ text } = rewritePriority(text, node, priority));
            return commit(filePath, text);
          }

          if (spec.stateVerbs && operation === 'clear') {
            if (!detached && !useFileBackend()) return fail(guidanceRequiresApi(`${view} clear`));
            // Entry-scoped, state-scoped (D10): top-level finished tasks
            // ride out with subtrees; nested lines of kept parents stay.
            const finished = entries.filter(t => t.marker === 'DONE' || t.marker === 'CANCELED');
            if (!finished.length) return fail('nothing to clear (no DONE or CANCELED tasks).');
            const { filePath, text: source } = await readSource();
            const { text } = planClear(source, finished);
            return commit(filePath, text);
          }

          fail(`unknown operation "${operation}"; expected ${spec.verbList}.`);
        } catch (ex) {
          fail(ex);
        }

        // shared file plumbing for mutating verbs (throws route through fail)
        async function readSource() {
          if (detached) return { filePath: null, text: given.content }; // no file; stdin is the source
          const { path: filePath } = await identify(given);
          if (!filePath || !(await exists(filePath))) throw new Error(`could not locate the file for "${given}".`);
          const stat = await Deno.stat(filePath);
          return { filePath, text: await Deno.readTextFile(filePath), mtime: stat.mtime.getTime() };
        }
        // write-back sink: graph pages write the file once (silent
        // success, optional receipt); a detached page has no file — the
        // command returns the modified page on stdout (D20, CQS).
        function commit(filePath, text, receipt) {
          if (!filePath) return resolve([text.replace(/\s+$/, '')]);
          return Deno.writeTextFile(filePath, text).then(() => resolve(receipt ?? []));
        }
        function uniqueNodes(register, shaArgs) {
          const nodes = [];
          for (const shaArg of shaArgs) {
            const node = findBySha(register, shaArg); // addressing bypasses audience (D10)
            if (!nodes.includes(node)) nodes.push(node);
          }
          return nodes;
        }
      });
    };
  };
}

const tasks = address('tasks');
const blockscmd = address('blocks');

// Intake for the addressed views. A term on the command line locates
// content in the graph, as always. With no term, piped stdin is read
// whole (blank lines are structure — incoming()'s line-per-name walk
// cannot carry it): if it parses into blocks, the page is worked
// detached; if not, the lines are terms piped the old way (D20).
const ADDRESS_VERBS = ['ls', 'get', 'set', 'unset', 'priority', 'add', 'replace', 'rm', 'clear'];
// A page shape test (not a full parse): any bullet, heading, or property
// line means the pipe can carry blocks; plain term lines (names, dates)
// never match. Keeps term-piping from parsing (and parser warnings) per
// line, and lets blank lines survive into detached mode intact.
function looksLikePage(text) {
  return /^\s*(?:[-*+]\s|#{1,6}\s|[^\s:]+::\s)/m.test(text);
}

function pageIn(g, view) {
  return async function (options, ...args) {
    const f = g(options);
    const run = tsk => promise(tsk.map(fmt(options))).catch(abort).then(println);
    if (Deno.isatty(Deno.stdin.rid) || (args[0] && !ADDRESS_VERBS.includes(args[0]))) {
      return run(f(...args)); // graph page (or today's no-term guidance)
    }
    const text = await new Response(Deno.stdin.readable).text();
    const lines = text.split('\n').filter(l => l.trim());
    if (!looksLikePage(text)) {
      // the pipe holds terms, as it always has
      if (!lines.length) return run(f(...args));
      for (const line of lines) await run(f(line, ...args));
      return;
    }
    return run(f({ content: text }, ...args));
  };
}
const tasksCmd = pageIn(tasks, 'tasks');
const blocksCmd = pageIn(blockscmd, 'blocks');


function ident(){
  return function(given){
    return given ? tskIdentify(given).
      map(obj => console.log(JSON.stringify(obj, null, 2))) : Task.of(null);
  }
}

function search(term){
  if (useFileBackend()) {
    return tskFileIndex().chain(index => new Task(async function(reject, resolve){
      try { resolve(await searchPages(index, term)); } catch (ex) { reject(ex); }
    }));
  }
  return new Task(function(reject, resolve){
    tskLogseq('logseq.Editor.search', [term]).
      fork(reject, async function(result){
        const pageIds = new Set()
        result?.
          blocks?.
          map(block => block['block/page']).
          forEach(id => pageIds.add(id));

        const pageNames =
          await Promise.all(Array.from(pageIds).
            map(async function(id){
              try {
                const pageResult = await callLogseq('logseq.Editor.getPage', [id]);
                return pageResult?.originalName;
              } catch (cause) {
                reject(new Error(`Could not get page ${id}.`, {cause}));
              }
            }));

        resolve(pageNames);
      });
  });
}

function tskNamed(id, options = {}){
  return tskIdentify(id).map(function({given, name, alias}){
    return !options.unaliased || !alias ? name : null;
  });
}

function constantly(f){
  return () => f;
}

function tskPagePath(name){
  return tskIdentify(name).map(({path}) => path);
}

const path = constantly(tskPagePath);

function tags(options){
  return has(options, "tags");
}

function alias(options){
  return has(options, "alias");
}

const aka = comp(async function(results){
  const result = await results;
  return result?.[0];
}, promise, alias({format: "md"}));

function qryProps(prop, vals, mode = "any"){
  return new Task(function(reject, resolve){
    try {
      if (!['any', 'all'].includes(mode)){
        throw new Error(`Mode must be "any" or "all" and was "${mode}".`);
      }
      if (vals.length === 0) {
        throw new Error('At least one prop value is required');
      }
      if (useFileBackend()) {
        return tskFileIndex().map(index => pagesWithProp(index, prop, vals, mode)).fork(reject, resolve);
      }
      const conditions = vals.map(val => `[(contains? ?prop "${val}")]`).join(' ');
      const whereClause = mode === 'any' ? `(or ${conditions})` : conditions;
      return qry(`[:find (pull ?page [:block/original-name])
                    :where
                    [?page :block/properties ?props]
                    [(get ?props :${prop}) ?prop]
                    ${whereClause}]`).
        fork(reject, function(results){
          const names = results.map(([item]) => item?.["original-name"]).filter(name => name);
          resolve(names);
        });
    } catch (error) {
      reject(error);
    }
  })
}

function has(options, prop = null){
  if (options.all && options.any) {
    abort(new Guidance('--all and --any options are mutually exclusive'));
  }

  function qry(prop, ...vals){
    return qryProps(prop, vals, options.any ? 'any' : 'all');
  }

  return prop ? qry.bind(null, prop) : qry;
}

function qryBacklinks(name, limit = Infinity){
  return new Task(async function(reject, resolve){
    try {
      if (!name) {
        throw new Error('Page name is required');
      }

      if (useFileBackend()) {
        const ids = await identify(name);
        const index = await promise(tskFileIndex());
        const names = await scanReferences(index, [name, ids.normalized, ids.name, ids.alias]);
        resolve(names.slice(0, limit));
        return;
      }

      const items = await promise(qry(`[:find (pull ?b [:block/content :block/page]) :where [?b :block/path-refs ?p] [?p :block/name "$1"]]`, name.toLowerCase()).map(take(limit)));

      const pageIds = new Set()
      items?.forEach(item => {
        const block = item?.[0];
        if (block?.page?.id) {
          pageIds.add(block.page.id);
        }
      });

      // Get page details for each unique page ID
      const pageNames = new Set()
      for (const pageId of pageIds) {
        try {
          const pageResult = await callLogseq('logseq.Editor.getPage', [pageId])
          if (pageResult && pageResult.originalName) {
            pageNames.add(pageResult.originalName);
          }
        } catch (cause) {
          throw new Error(`Could not get page ${pageId}.`, {cause});
        }
      }

      resolve(Array.from(pageNames));

    } catch (error) {
      reject(error);
    }
  });
}

function backlinks(options){
  return function(name){
    return qryBacklinks(name, options.limit);
  }
}

function query(options){
  return function(query, ...args){
    if (config.logseq.backend === 'file') return Task.rejected(guidanceRequiresApi('query'));
    return qryWith(options.simple ? 'logseq.DB.q' : 'logseq.DB.datascriptQuery', query, ...args)
      .map(take(options.limit))
      .map(results => options.flatten && !options.simple ? results.flat() : results);
  }
}

function qry(template, ...args){
  return qryWith('logseq.DB.datascriptQuery', template, ...args);
}

function qryWith(method, template, ...args){
  const query = config?.query?.[template] ?? template;
  return new Task(function(reject, resolve){
    const q = args.reduce(function(q, value, idx){
      return q.replaceAll(`$${idx + 1}`, value);
    }, query);
    const placeholder = /\$(\d+)/g;
    const params = query.search(placeholder) !== -1;
    const ready = q.search(placeholder) === -1;
    if (!ready) {
      reject(new Guidance(`Supply placeholders: ${q}`));
    } else {
      //console.log({q, args, params})
      tskLogseq(method, params ? [q] : [q, ...args]).fork(reject, resolve);
    }
  });
}

function qryPage(name){
  return qry(`[:find (pull ?p [*]) :where [?p :block/original-name "$1"]]`, name);
}

// File-backed qryPage: synthetic result in the API shape fmtProps
// consumes, with properties-text-values taken verbatim from the
// preamble (what the file says; see spec semantic differences).
function qryPageFile(name){
  return tskFileIndex().map(index => {
    const entry = index.byName.get(name.toLowerCase());
    return entry ? [[{"original-name": entry.originalName, "properties-text-values": entry.properties}]] : [];
  });
}

function fmtProps(options, selected = []){
  return function([name, results]){
    const ptv = results[0]?.[0]?.["properties-text-values"];
    const required = !options.required || options.required.reduce(function(has, key){
      return has && !!ptv?.[key];
    }, true);

    if (options.format === 'json') {
      return [name, ptv ? results : null];
    } else if (options.format === 'md') {
      try {
        const unlabeled = options.unlabeled || [];
        const props = Object.entries(ptv || {}).filter(function([key, vals]){
          return selected.length === 0 || selected.includes(key);
        }).map(function([key, vals]){
          return unlabeled.includes(key) ? vals : `${key}:: ${vals}`;
        });
        return [name, required && props.length ? props : null];
      } catch {
        return [name, null];
      }
    } else {
      throw new Error(`Unknown format: ${options.format}`);
    }
  }
}

function fmtBody({heading, format, vacant}){
  return function([name, content]){
    if (format === 'json') {
      return [name, content];
    } else if (format === 'md') {
      const lines = [];
      const furniture = heading && name && (vacant || content);
      if (furniture) {
        lines.push(`${'#'.repeat(heading)} ${name}`.trim());
      }
      if (content) {
        typeof content == 'object' ? lines.push(...content) : lines.push(content);
      }
      if (furniture) {
        lines.push("");
      }
      return lines;
    }
  }
}

function props(options){
  return function(given, ...properties){
    return given ? tskNamed(given).
      chain(Task.juxt(Task.of, useFileBackend() ? qryPageFile : qryPage)).
      map(fmtProps(options, properties)).
      map(fmtBody(options)) : Task.of(null);
  }
}

//TODO handle `notes props Assisting` with or without piping
function demand(...whats){
  return /*isPiped ?*/ whats.map(what => `[${what}]`).join(' ') /*: whats.map(what => `<${what}>`).join(' ')*/;
}

function tskGetAllPages({type = "regular", limit = Infinity, touch = false, date = false, committed = false, format = 'md'} = {}){
  let parsedLimit;
  try { parsedLimit = parsePageLimit(limit); } catch (error) { return Task.rejected(error); }
  if (touch || parsedLimit.seconds !== null) {
    return tskFileIndex().chain(index => new Task((reject, resolve) => {
      touchedPages(index, {type, limit, committed}).then(resolve, reject);
    })).map(reports => format === 'json' ? reports : renderTouchedPages(reports, {date}));
  }
  limit = parsedLimit.count;
  if (useFileBackend()) {
    return tskFileIndex().map(index => listPages(index, type)).map(take(limit));
  }
  const filters = {"journal": item => !!item["journal?"], "regular": item => !item["journal?"]}
  const f = filters[type];
  const filter = f ? results => results.filter(f) : results => results;
  return tskLogseq('logseq.Editor.getAllPages')
    .map(filter)
    .map(results => results.map(page => page?.originalName))
    .map(take(limit));
}

async function wipe(options, pageName){
  try {
    if (config.logseq.backend === 'file') throw guidanceRequiresApi('wipe');
    const result = await wipeCommand(pageName, options);

    if (result.alreadyEmpty) {
      if (result.propertiesCount > 0) {
        console.log(`✅ Page '${pageName}' already only contains properties`);
      } else {
        console.log(`✅ Page '${pageName}' is already empty`);
      }
      return;
    }

    if (result.deletedCount === result.totalCount) {
      console.log(`✅ Wiped ${result.deletedCount} content blocks from page '${pageName}' (preserved ${result.propertiesCount} property blocks)`);
    } else {
      throw new Error(`Only deleted ${result.deletedCount} out of ${result.totalCount} blocks`);
    }

  } catch (error) {
    abort(error);
  }
}

async function proposed(given) {
  return await promise(tskNamed(given)) ?? given;
}

async function write(options, given) {
  try {
    const { path } = await identify(given);

    const create = !(await exists(path))

    if (!create && !options.overwrite) {
      throw new Guidance(`Page '${path}' already exists`);
    }

    const file = await Deno.open(path, {
      write: true,
      create,
      truncate: true
    })

    await Deno.stdin.readable.pipeTo(file.writable)
  } catch (error) {
    abort(error)
  }
}

async function update(options, name){
  if (config.logseq.backend === 'file') {
    abort(guidanceRequiresApi('post/update'));
    return;
  }
  const prependMode = options.prepend || false;
  const overwriteMode = options.overwrite || false;
  const logger = getLogger(options.debug || false);
  const pageName = await proposed(name ?? datestamp());

  logger.log(`Page: ${pageName}, Prepend: ${prependMode}, Overwrite: ${overwriteMode}`);

  // Parse JSON payload
  let parsedPayload;
  try {
    const payload = await new Response(Deno.stdin.readable).text();

    if (!payload) {
      throw new Error("No payload received from stdin.");
    }

    parsedPayload = JSON.parse(payload);
  } catch (cause) {
    abort(new Error(`Error receiving payload.`, {cause}));
  }

  // Call purge if overwrite mode is enabled
  if (overwriteMode) {
    logger.log("Overwrite mode enabled, purging page first...");

    try {
      await wipeCommand(pageName, options);
    } catch (error) {
      logger.log(`Warning: Purge had issues, continuing with overwrite... ${error.message}`);
      // Continue with overwrite even if purge had issues
    }
  }

  // Check if page exists and get page info
  let pageCheck;
  try {
    pageCheck = await callLogseq('logseq.Editor.getPage', [pageName]);

  } catch (error) {
    abort(`Error checking page existence: ${error.message}`);
  }

  logger.log(`Page check result: ${JSON.stringify(pageCheck)}`);

  let insertResponse;

  if (pageCheck && pageCheck.uuid) {
    // Page exists
    const pageUuid = pageCheck.uuid;
    logger.log(`Page exists with UUID: ${pageUuid}`);

    if (prependMode) {
      logger.log("Prepending content...");

      // Get all page blocks to check for properties
      const blocks = await callLogseq('logseq.Editor.getPageBlocksTree', [pageName]);

      // Find the last block with properties
      let lastPropertiesBlock = null;
      if (blocks && Array.isArray(blocks)) {
        for (const block of blocks) {
          if (block.properties && Object.keys(block.properties).length > 0) {
            lastPropertiesBlock = block;
          }
        }
      }

      if (lastPropertiesBlock) {
        logger.log(`Found properties, inserting after them...`);
        logger.log(`Properties content: ${lastPropertiesBlock.content}`);

        // Insert after the properties block using sibling:true
        insertResponse = await callLogseq('logseq.Editor.insertBatchBlock', [
          lastPropertiesBlock.uuid,
          parsedPayload,
          { sibling: true }
        ]);
      } else {
        logger.log("No properties found, prepending to top...");

        // Prepend using page UUID with {sibling: false, before: true}
        insertResponse = await callLogseq('logseq.Editor.insertBatchBlock', [
          pageUuid,
          parsedPayload,
          { sibling: false, before: true }
        ]);
      }
    } else {
      logger.log("Appending content...");

      const blocks = await callLogseq('logseq.Editor.getPageBlocksTree', [pageName]);

      if (blocks && Array.isArray(blocks) && blocks.length > 0) {
        const lastBlockUuid = blocks[blocks.length - 1].uuid;
        logger.log(`Appending after block: ${lastBlockUuid}`);

        // Append after last block using sibling:true
        insertResponse = await callLogseq('logseq.Editor.insertBatchBlock', [
          lastBlockUuid,
          parsedPayload,
          { sibling: true }
        ]);
      } else {
        logger.log("Page is empty, inserting at top...");

        insertResponse = await callLogseq('logseq.Editor.insertBatchBlock', [
          pageUuid,
          parsedPayload,
          { sibling: false }
        ]);
      }
    }
  } else {
    // Page doesn't exist, create it
    logger.log("Page doesn't exist, creating new page...");

    const createResponse = await callLogseq('logseq.Editor.createPage', [pageName, {}]);

    if (createResponse && createResponse.uuid) {
      const pageUuid = createResponse.uuid;
      logger.log(`Created page with UUID: ${pageUuid}`);

      // Insert into new page using page UUID
      insertResponse = await callLogseq('logseq.Editor.insertBatchBlock', [
        pageUuid,
        parsedPayload,
        { sibling: false }
      ]);
    } else {
      abort("Error creating page");
    }
  }

  // Check if insertion was successful
  if (insertResponse === null) {
    const blockCount = Array.isArray(parsedPayload) ? parsedPayload.length : 1;
    const action = prependMode ? "Prepended" : "Appended";
    console.log(`✅ ${action} ${blockCount} blocks to page '${pageName}'`);
  } else if (Array.isArray(insertResponse)) {
    const blockCount = insertResponse.length;
    const action = prependMode ? "Prepended" : "Added";
    console.log(`✅ ${action} ${blockCount} blocks to page '${pageName}'`);
  } else {
    abort("Error creating page");
  }
}

async function parse(){
  const input = await new Response(Deno.stdin.readable).text();

  if (!input.trim()) {
    console.error("Error: No input provided via stdin");
    Deno.exit(1);
  }

  const blocks = LogseqPage.parse(input);
  console.log(JSON.stringify(blocks, null, 2));
}

function pages(options){
  return constantly(tskGetAllPages(options));
}

const PIPEABLE = `📨`;
const PIPED = `📥`;

const program = new Command()
  .name('nt')
  .description(`A general-purpose tool for interacting with Logseq content.

 Term is shorthand for page name. A page named "Coding" is referenced as [[Coding]] or #Coding.

 ${PIPEABLE} = supply primary argument directly or pipe them in
 ${PIPED} = pipeline-only operations

`.trim())
  .version('1.0.0-beta')
  .stopEarly();

program
  .command('pages')
  .description(`List pages`)
  .option('-t, --type <type:string>', 'Page type (regular|journal|all)', 'regular')
  .option('-f, --format <type:string>', 'Output format (md|json)', {default: 'md'})
  .option('--json', 'Output JSON format')
  .option('--limit <limit:string>', 'Entry count, none (no limit), or age cutoff such as 1d or 5h (implies --touch; units: s, m, h, d, w, mo; mo = 30 days)', 'none')
  .option('--touch', 'List pages newest modified first, with aligned names and ages (file modification times)')
  .option('--committed', 'Use last commit date instead of file modification time (implies --touch)')
  .option('--date', 'Show modification timestamps as YYYY-MM-DD HH:mm (UTC) instead of relative ages in the touch view')
  .example("Recently modified pages with dates", "nt pages --touch --date --limit 20")
  .example("Last week’s modified pages with dates", "nt pages --limit 1w --date")
  .example("20 most recently modified pages", "nt pages --touch --limit 20")
  .example("All pages modified within the last day (implies --touch)", "nt pages --limit 1d")
  .example("All pages modified within the last 5 hours (implies --touch)", "nt pages --limit 5h")
  .example("All pages modified within the last 15 minutes", "nt pages --limit 15m")
  .example("All pages modified within the last 30 seconds", "nt pages --limit 30s")
  .example("All pages modified within the last week", "nt pages --limit 1w")
  .example("All pages modified within the last 30 days", "nt pages --limit 1mo")
  .example("Pages last committed within the last day", "nt pages --committed --limit 1d")
  .example("List regular pages", "nt pages")
  .example("List regular and journal pages", "nt pages -t all")
  .example("List regular pages as json", "nt pages --json")
  .action(pipeable(pages));

program
  .command('page')
  .alias('p')
  .description(`Get content for a term ${PIPEABLE}`)
  .arguments(demand("name|datestamp"))
  .option('-f, --format <type:string>', 'Output format (md|json)', {default: 'md'})
  .option('--json', 'Output JSON format')
  .option('--heading <level:number>', 'Heading level (0-5, where 0=no heading)', {default: 1})
  .option('--vacant', 'Include vacant entries')
  .option('--hierarchy', 'Append flat namespace breadcrumbs for ancestors and descendants (Markdown only)')
  .option('--dense-hierarchy', 'Append flat hierarchy using unsplit page names (Markdown only)')
  .option('--with-props', 'Include individual properties in content filtering')
  .option('--filter [table:string]', 'Select filter table from config', { default: "agent" })
  .option('-l, --less [patterns:string]', 'Less content matching regex patterns', { collect: true })
  .option('-o, --only [patterns:string]', 'Only content matching regex patterns', { collect: true })
  .example("List terms referenced in page content", "nt page Mission | nt terms")
  .example("Show content for referenced terms", "nt page Mission | nt terms | nt page")
  .example("Show content for selected terms", `nt list Atomic "Clojure Way" | nt page`)
  .example("Show content minus bare and md links", `nt page "Start With Why" --less '^https?://[^)]+$' --less '^\[.*\]\(https?://[^)]+\)$'`)
  .example("Show only bare and md links", `nt page "Start With Why" --only '^https?://[^)]+$' --only '^\[.*\]\(https?://[^)]+\)$'`)
  .example("Show content minus tasks", `nt page Atomic --less '^(TODO|DOING|DONE|WAITING|NOW|LATER)'`)
  .example("Show only tasks", `nt page Atomic --only '^(TODO|DOING|DONE|WAITING|NOW|LATER)'`)
  .example("Show content minus filters", `nt page Atomic --less tasks --less links`)
  .example("Show only content for filters", `nt page Atomic --only tasks --only links`)
  .example("Show agent-facing content per filters", `nt page Atomic --less`)
  .example("Show human-facing content per filters", `nt page Atomic --only`)
  .example(`Find mention of "components" on a page`, `nt page Atomic | grep -C 3 components`)
  .example(`Show journal page for select date, no heading`, `nt p --heading=0 2025-12-03`)
  .action(pipeable(page));

program
  .command('recipe')
  .description(`Return recipe TODOs or their rationale from a template page ${PIPEABLE}\n\nA template page has a Recipe section with a flat list of TODOs: one top-level TODO per step, with no nested subtasks. Steps are broad waypoints; decompose them in the working copy as they reach the front of the queue. Put supporting guidance in the Rationale section, with one heading per TODO. Each heading must match the TODO text exactly (without TODO), in the same order. Every invocation validates the complete pair; mismatches throw an error. Copy the recipe to use it; leave the template's source TODOs untouched.`)
  .arguments(demand('name'))
  .option('--overview', 'Prepend the preamble above Recipe, excluding page properties; works with --step and --rationale')
  .option('--rationale', 'Append the full Rationale section, or rationale for the selected step')
  .option('--no-tasks', 'Suppress TODOs; requires --overview or --rationale')
  .option('--step <number:integer>', 'Select one recipe TODO by its one-based position')
  .example('Extract a workflow recipe', 'nt recipe "Templates/Coding Workflow"')
  .example('Read the overview and recipe', 'nt recipe "Templates/Coding Workflow" --overview')
  .example('Read the whole rationale without tasks', 'nt recipe "Templates/Coding Workflow" --rationale --no-tasks')
  .example('Read guidance for one step', 'nt recipe "Templates/Coding Workflow" --step 3 --rationale')
  .action(pipeable(recipe));

program
  .command('tasks')
  .description(`Present only the tasks on a page, as a ledger ${PIPEABLE}\n\nTasks are every TODO/DOING/DONE/WAITING/CANCELED/NOW/LATER block, collected recursively with their subtrees (nested bullets are content, not tasks). Each task gets a 6-char content hash (@sha), stable across marker changes, for get and set. Operations: ls [@scope] [MARKER...], get @sha, set MARKER @sha..., unset @sha..., priority A|B|C|- @sha..., add \"summary\" [@sha] [manner], replace @sha \"content\" (prints the new @sha), rm @sha, clear. set DONE is gated: every task beneath must be DONE/CANCELED first (recursively) unless --force; CANCELED needs no force. Marker filters apply to the listed level only; --flat (applied after scoping) lists without hierarchy. Manners: append/prepend place a child, before/after a sibling; default append, before/after need @sha. clear drops DONE/CANCELED entries with their subtrees. rm drops one addressed block whole (its subtree included); it refuses when children exist unless --force. Audience: #Agent/#Human tags override the page default (task-access:: agent, else human); --agent/--human present to that audience, --all skips filtering; untagged tasks are visible to both. Detached pages: omit the page term and pipe the page on stdin to act on content outside the graph — queries answer as usual, commands print the modified page (nothing is written; land it with nt graft).`)
  .arguments('[name] [operation:string] [args...]')
  .option('--agent', 'Present to an agent (tasks tagged #Human are hidden)')
  .option('--human', 'Present to a human (tasks tagged #Agent are hidden)')
  .option('--all', 'No audience filtering')
  .option('--flat', 'List tasks without hierarchy; with a scope (@sha) or marker filter, applies at every level reached')
  .option('--plain', 'Render tasks verbatim; omit @sha annotations')
  .option('--force', 'Override gates: set DONE while subtasks remain open; rm a block that has children')
  .option('-f, --format <type:string>', 'Output format (md|json)', {default: 'md'})
  .example('List the tasks on a page', 'nt tasks "Factory"')
  .example('List agent-facing tasks', 'nt tasks "Factory" --agent')
  .example('Open work only', 'nt tasks "Factory" ls TODO DOING')
  .example('Every task at any depth, one line each', 'nt tasks "Factory" --flat')
  .example('Sub-hierarchy listing', 'nt tasks "Factory" ls @a7a22c TODO')
  .example('One task with its subtasks', 'nt tasks "Factory" get @df4ed0')
  .example('Advance a task', 'nt tasks "Factory" set DONE @df4ed0')
  .example('Advance several at once', 'nt tasks "Factory" set DOING @df4ed0 @a4746e')
  .example('Drop the marker (plain bullet)', 'nt tasks "Factory" unset @df4ed0')
  .example('Add a task (bottom of page, the default)', 'nt tasks "Factory" add "Try the sprite runtime"')
  .example('Add under a task', 'nt tasks "Factory" add "Sketch the loop" @a7a22c append')
  .example('Add beside a task', 'nt tasks "Factory" add "Retire the old queue" @a7a22c after')
  .example('Drop finished work', 'nt tasks "Factory" clear')
  .example('Drop one task with its subtree', 'nt tasks "Factory" rm @df4ed0 --force')
  .example('Set priority (sha survives; - clears it)', 'nt tasks "Factory" priority B @a7a22c @ecc459')
  .example('List a detached page', 'nt tasks < drafts/plan.md ls TODO')
  .example('Advance a detached task (modified page comes back out)', 'nt tasks < drafts/plan.md set DONE @df4ed0 > drafts/plan.new.md')
  .action(tasksCmd);

program
  .command('blocks')
  .description(`Every content block on a page, addressed ${PIPEABLE}\n\nThe general view of the addressing layer (specs/tasks.md): headings, bullets, and tasks alike, each block carrying a 6-char content hash (@sha) for get, add, replace, and rm (replace prints the new @sha). Title line and properties are never addressed. Structure (markers, priorities, property lines) is outside the hash; content (including hashtags and the ## heading sigil) is inside; addresses render after state tokens, before content — headings lead with theirs. Parent digests compose from children (a parent is the sum of its descendants minus unsharded bits). Entries show full subtrees; --flat lists every block, one line each, judged on its own tags. blocks-access:: + #Agent/#Human set the audience view like tasks; state verbs (set/unset/priority/clear) live in nt tasks; rm removes one addressed block whole and refuses when children exist unless --force. Detached pages: omit the page term and pipe the page on stdin to act on content outside the graph — queries answer as usual, commands print the modified page (nothing is written; land it with nt graft).`)
  .arguments('[name] [operation:string] [args...]')
  .option('--agent', 'Present to an agent (blocks tagged #Human are hidden)')
  .option('--human', 'Present to a human (blocks tagged #Agent are hidden)')
  .option('--all', 'No audience filtering')
  .option('--flat', 'Every block at any depth, one line each; applied after scoping')
  .option('--plain', 'Render blocks verbatim; omit @sha annotations')
  .option('--force', 'With rm: remove children along with their block')
  .option('-f, --format <type:string>', 'Output format (md|json)', {default: 'md'})
  .example('List a page\'s blocks', 'nt blocks "Factory"')
  .example('Inside a section', 'nt blocks "Factory" ls @3f2a1b')
  .example('One block with its subtree', 'nt blocks "Factory" get @a3086c')
  .example('Append a bullet to a section', 'nt blocks "Factory" add "New item" @3f2a1b append')
  .example('Remove a leaf block', 'nt blocks "Factory" rm @a3086c')
  .example('Flat, agent view', 'nt blocks "Factory" --flat --agent')
  .example('List a detached page', 'cat drafts/plan.md | nt blocks')
  .example('Append to a detached page (modified page comes back out)', 'nt blocks < drafts/plan.md add "Detail" > drafts/plan.new.md')
  .action(blocksCmd);

// Graft: a detached page (a file anywhere — worked over by nt tasks/blocks
// via stdin) lands in the graph. The file moves, not a copy of it: the
// detached draft stops existing where it was (--copy leaves it). Name is
// the explicit argument, else the file's title:: preamble property; with
// neither there is nothing to graft under, so the command refuses.
async function graft(options, from, given) {
  try {
    let text;
    try {
      text = await Deno.readTextFile(from);
    } catch {
      throw new Guidance(`no page file at '${from}'.`);
    }
    if (!useFileBackend()) throw guidanceRequiresApi('graft');
    const declared = parsePreamble(text).get('title');
    const title = given || (declared && (parsePropList(declared)[0] ?? declared));
    if (!title) throw new Guidance(`nt graft needs a page name: pass one, or add a title:: property to '${from}'.`);
    const { name, path: dest } = await identify(title);
    if (!dest) throw new Error(`could not resolve a path for page "${title}".`);
    if (!options.overwrite && await exists(dest)) {
      throw new Guidance(`page '${name}' already exists at ${dest}; pass --overwrite to replace it.`);
    }
    await Deno.mkdir(dirname(dest), { recursive: true });
    if (options.copy) {
      await Deno.copyFile(from, dest);
    } else {
      try {
        await Deno.rename(from, dest);
      } catch {
        await Deno.copyFile(from, dest); // different device: relocate by copy+remove
        await Deno.remove(from);
      }
    }
    console.log(`✅ Grafted '${name}' ${options.copy ? 'copied' : 'moved'} → ${dest}`);
  } catch (error) {
    // same voice as the addressing core: problems on stdout, exit 1 —
    // graft is driven by agents working detached pages, not only hands
    Deno.exitCode = 1;
    const text = String(error?.message ?? error).replace(/^nt graft:\s*/, '');
    console.log(`nt graft: ${text}`);
  }
}

program
  .command('graft')
  .description(`Move a detached page into the graph\n\nThe file lands at its page path (pages/… or journals/…) and is moved, not copied, unless --copy — what you worked detached is exactly what lands, byte for byte. The page name is the argument, else the file's title:: preamble property; with neither the command refuses (nothing to graft under). Refuses when the page already exists unless --overwrite. Works with pages shaped by nt tasks / nt blocks in stdin mode (queries answer, commands print the modified page).`)
  .arguments('<path> [name]')
  .option('--copy', 'Copy into the graph; leave the original where it is')
  .option('--overwrite', 'Replace the page if it already exists')
  .example('Graft using the file\'s title:: property', 'nt graft drafts/plan.md')
  .example('Graft under an explicit name', 'nt graft drafts/plan.md "Factory"')
  .example('Keep the draft in place too', 'nt graft drafts/plan.md Factory --copy')
  .example('Work detached, then land it', 'nt tasks < drafts/plan.md set DONE @df4ed0 > drafts/plan.new.md && nt graft drafts/plan.new.md Factory')
  .action(graft);

program
  .command('post')
  .description(`Sends content to page or, if omitted, to today's journal entry ${PIPED}`)
  .arguments("[name] [content]")
  .option('-a, --append', 'Append mode (the default if omitted)')
  .option('-p, --prepend', 'Prepend mode')
  .option('--overwrite', 'Purges any existing page content (not properties)')
  .option('--debug', 'Enable debug output')
  .example("Append content to current journal page", `echo "Walked for 1h" | nt post`)
  .example("Append item to target page", `nt post Diet "Egg sandwich"`)
  .example("Append list of items to target page", `nt list Milk Bread Eggs" | nt post Groceries`)
  .example("Replace target page", `nt post Groceries "Ranch Dressing\\nCream Cheese\\nBuffalo Sauce\\nChicken" --overwrite`)
  .example("Prepend block to target page", `nt post Call "Mom" --prepend`)
  .example(`Clone a page`, `nt p --heading=0 "Recipe Template" | nt post Lasagna`);

program
  .command('update')
  .hidden()
  .description(`Append blocks to page from stdin ${PIPED}`)
  .arguments("[name]")
  .option('-p, --prepend', 'Prepend instead of append')
  .option('--debug', 'Enable debug output')
  .option('--overwrite', 'Purge any existing page content (not properties)')
  .action(update);

program
  .command('write')
  .description(`Write page from stdin`)
  .arguments("<name>")
  .option('--overwrite', 'Overwrite existing page content')
  .action(write);

program
  .command('wipe')
  .description('Wipe content, but not properties, from a page')
  .arguments(demand("name"))
  .option('--debug', 'Enable debug output')
  .action(wipe);

program
  .command('export')
  .description(`Export page content to destination`)
  .arguments("<name>")
  .option('--heading <level:number>', 'Heading level (0-5, where 0=no heading)', {default: 0})
  .option('--dest', 'The directory (with or without filename) to write the file')
  .option('--overwrite', 'Overwrite if file already exists');

program
  .command('tags')
  .alias('t')
  .description(`List pages with all the given tags ${PIPEABLE}`)
  .arguments(demand("tags..."))
  .option('--all', 'Require all tags to be present (default)')
  .option('--any', 'Require any tag to be present')
  .option('-f, --format <type:string>', 'Output format (md|json)', {default: 'md'})
  .option('--json', 'Output JSON format')
  .example("List pages tagged Writing", "nt tags Writing")
  .example("Show content for terms tagged Writing", "nt tags Writing | nt page")
  .example("List pages tagged Writing and Editing", "nt tags Writing Editing")
  .example("List pages tagged Writing or Editing", "nt tags Writing Editing --any")
  .example("List pages tagged Writing and Editing, explicit", "nt tags Writing Editing --all")
  .example("Normalize a tag then find pages tagged with it", "nt name writing | nt tags")
  .example("Normalize tags then find pages tagged with either", "nt l writing editing | nt n | nt tags")
  .example("List pages with tags, piped in", `nt list Atomic Clojure\ Way | nt tags`)
  .example("List pages with tags, directly", `nt tags Atomic & nt tags Clojure\ Way`)
  .example("List pages with tags, args expansion", `printf "%s\\n" Atomic Clojure\ Way | xargs -I {} nt tags {}`)
  .example("List pages with tags, pwsh", `'Atomic', 'Clojure Way' | % { nt tags $_ }`)
  .action(pipeable(tags));

program
  .command('has')
  .alias('h')
  .description(`List pages having a given prop with value(s) ${PIPEABLE}`)
  .arguments(demand("prop", "vals..."))
  .option('--all', 'Require ALL tags to be present (default)')
  .option('--any', 'Require ANY tag to be present')
  .option('-f, --format <type:string>', 'Output format (md|json)', {default: 'md'})
  .option('--json', 'Output JSON format')
  .action(pipeable(has));

program
  .command('prereq')
  .description(`Recursively list prerequisite terms ${PIPEABLE}`)
  .arguments(demand("name"))
  .action(pipeable(constantly(tskPrerequisites)))
  .example("List several terms and their unique prerequisites", `nt list Coding Tasking Decomposing | nt prereq | nt seen | nt page`)
  .example("List properties for all prerequisites for a term", `nt prereq Coding | xargs -I {} nt props {} --vacant`);

program
  .command('path')
  .description(`The path to the page file ${PIPEABLE}`)
  .arguments(demand("name"))
  .example("Display the file system path to the page", `nt path "Article Ideas"`)
  .example(`Open Moussaka page for editing in VS Code`, `nt path Moussaka | xargs code`)
  .example("Undoing recent changes, human or agent, to select page", "nt path Moussaka | xargs git restore")
  .action(pipeable(path));

program
  .command('props')
  .description(`Get properties for a term ${PIPEABLE}`)
  .arguments("[name] [properties...]")
  .option('-f, --format <type:string>', 'Output format (md|json)', {default: 'md'})
  .option('-u, --unlabeled <string>', "Drop the property label", {collect: true})
  .option('-r, --required <string>', "Required property", {collect: true})
  .option('--json', 'Output JSON format')
  .option('--heading <level:number>', 'Heading level (0-5, where 0=no heading)', {default: 1})
  .option('--vacant', 'Include vacant entries')
  .example("Show tags on certain pages, piped in", `nt list Atomic "Clojure Way" | nt props tags`)
  .example("Show tags on certain pages, directly", `nt props Atomic tags & nt props "Clojure Way" tags`)
  .example("Show tags on certain pages, args expansion", `printf "%s\\n" Atomic "Clojure Way" | xargs -I {} nt props {} tags`)
  .example("Show tags on certain pages, pwsh", `'Atomic', 'Clojure Way' | % { nt props $_ tags }`)
  .action(pipeable(props));

program
  .command('search')
  .alias('s')
  .description(`Search pages ${PIPEABLE} (file backend: substring match over page contents, not fuzzy search)`)
  .arguments(demand("term"))
  .option('-f, --format <type:string>', 'Output format (md|json)', {default: 'md'})
  .option('--json', 'Output JSON format')
  .action(pipeable(constantly(search)));

program
  .command('name')
  .alias('n')
  .description(`Normalize a term from a page ID or case-insensitive reference. ${PIPEABLE}`)
  .arguments(demand("id|name"))
  .option('-f, --format <type:string>', 'Output format (md|json)', {default: 'md'})
  .option('--json', 'Output JSON format')
  .option('--unaliased', 'Names without alias')
  .example("Get the actual casing of a page name via stdin", `echo "writing voice" | nt n`)
  .example("Get the actual casing of a page name", `nt n "writing voice"`)
  .action(pipeable(function(options){
    return function(name){
      return tskNamed(name, options);
    }
  }));

program
  .command('ident')
  .hidden()
  .description(`Get identity details for a term ${PIPEABLE}`)
  .arguments(demand("id|name"))
  .action(pipeable(ident));

program
  .command('alias')
  .description(`Resolve a term from an alias ${PIPEABLE}`)
  .arguments(demand("alias"))
  .action(pipeable(alias));

program
  .command('backlinks')
  .alias('b')
  .description(`List pages that reference a given term ${PIPEABLE} (file backend: direct-reference scan; namespace descendants counted, inherited/block-ref nuances approximated)`)
  .arguments(demand("name"))
  .option('--limit <type:integer>', 'Limit to N entries (omit for no limit)', {default: Infinity})
  .option('-f, --format <type:string>', 'Output format (md|json)', {default: 'md'})
  .option('--json', 'Output JSON format')
  .action(pipeable(backlinks));

program
  .command('query')
  .alias('q')
  .description(`Run query supplying args (default: Datalog) ${PIPEABLE}`)
  .arguments("<query> [args...]")
  .option('-s, --simple', 'Run a Logseq simple query instead of Datalog')
  .option('--limit <type:integer>', 'Limit to N entries (omit for no limit)', {default: Infinity})
  .option('-f, --format <type:string>', 'Output format (md|json)', {default: 'md'})
  .option('--json', 'Output JSON format')
  .action(pipeable(query));

// External command stubs for help visibility
program
  .command('list')
  .alias('l')
  .arguments("[item...]")
  .description('List items');

program
  .command('day')
  .alias('d')
  .arguments("[offset]", {default: 0})
  .description(`Find date from offset ${PIPEABLE}`)
  .example(`Show today's journal page`, `nt day | nt page`)
  .example(`Show today's journal page name including dow`, `nt day | nt name`)
  .example(`Show yesterday's journal page (negatives are not options)`, `nt day -- -1 | nt page`)
  .example(`Show yesterday's journal page (piping avoids that dance)`, `-1 | nt day | nt page`)
  .example(`Show tomorrows's journal page`, `nt day 1 | nt page`)
  .example(`Show yesterday's, today's, and tomorrow's journal page in pwsh`, `-1, 0, 1 | nt day | nt page`)
  .example(`Review 90 days of journal entries in zsh`, `seq 0 -90 | nt day | nt page`)
  .example(`Review 90 days of journal entries in pwsh`, `0..-90 | nt day | nt page`)
  .example(`Review tasks from the past month`, `seq 0 -30 | nt day | nt page --only tasks`)

program
  .command('shell')
  .description('Extract allowlisted commands from shell:: properties on stdin; does not execute them')
  .option('--silent', 'Suppress ignored-command and config warnings on stderr')
  .example('Extract commands without warnings', 'nt page Developer | nt shell --silent');

program
  .command('about')
  .alias('a')
  .arguments(demand("name..."))
  .option('--hierarchy', 'Include namespace hierarchy in page content (already enabled by default)')
  .option('--omit <sections:string[]>', 'Omit generated sections by property key (e.g. shell, see-also); repeat --omit or use comma-separated keys', { collect: true })
  .description('Retrieves content for terms and their prerequisites; supplied terms are included by default')
  .option('-rc, --rcfiles', 'Include terms from .ntaboutrc files in the working directory, its ancestors, and your home directory')
  .option('--seeded [mode:string]', 'Show the incoming terms, then a ↓↓↓ boundary (this produces that), then the content they produce [wide|list|omit|only]', { default: "wide" })
  .option('--terms <json:string>', 'Include terms from a JSON array of strings')
  .option('--dotfile', 'Use the ~/.ntabout dotfile cache instead of the per-project cache')
  .option('--cache-bust', 'Clear ALL shared temporary render-cache entries before running, or only the current .ntabout in dotfile mode; use after notebook updates')
  .example('Include folder context and omit generated sections', 'nt about Delegating --omit shell --omit see-also --rcfiles')
  .example('Seeded, wide: terms on one space-joined line (the default mode)', 'nt about --seeded Coding')
  .example('Seeded, list: one term per line', 'nt about --seeded=list Coding')
  .example('Seeded, omit: suppress the term display; content only', 'nt about --seeded=omit Coding')
  .example('Seeded, only: show just the incoming terms and stop', 'nt about --seeded=only Coding')
  .action(pipeable(function(options){
    return function(name){
      return tskNamed(name, options).
        chain(Task.juxt(
          name => tskGetPage(name, options),
          name => tskPrerequisites(name).
            chain(prereqs => {
              if (!prereqs?.length) return Task.of(null);
              return Task.traverse(prereqs, prereq => tskGetPage(prereq, options)).
                map(content => prereqs.map((n, i) => content?.[i] ?? `# ${n}`).join('\n\n'));
            })
        )).
        map(([content, prereqContent]) => {
          const lines = [];
          if (content) lines.push(content);
          if (prereqContent) lines.push(prereqContent);
          return lines.join('\n\n');
        });
    }
  }));

program
  .command('expand')
  .description(`Expands terms found in content omitting any within fenced code blocks ${PIPEABLE}`)
  .option('--skill [name:string]', 'Build the prompt as a skill request naming this term; repeatable', { collect: true })
  .option('--action [name:string]', 'Alias of --skill; repeatable', { collect: true })
  .example('Expand prompt', 'nt expand "You are [[Coding]] a Sokoban game using [[Atomic]]."')
  .example('Expand piped-in prompt', 'echo "You are [[Coding]] a Sokoban game using [[Atomic]]." | nt expand')
  .example('Pass transcript to expanded prompt and pass to agent', 'cat video-transcript.md | nt expand "You are [[Extracting Wisdom]] from this transcript." | pi --print')
  .example('Pass transcript to skill request and pass to agent', 'cat video-transcript.md | nt expand --skill "Extracting Wisdom" | pi --print')

program
  .command('prop')
  .description('Rewrite page properties')
  .option('-a, --add <value>', 'Property to add (format: key=value)', { collect: true })
  .option('-r, --remove <value>', 'Property to remove (format: key=value)', { collect: true })
  .arguments(PIPED)
  .action(async (options) => {
    try {
      await prop(options);
    } catch (error) {
      abort(error);
    }
  });

program
  .command('parse')
  .description('Convert flat markdown to structured blocks')
  .arguments(PIPED)
  .action(parse);

program
  .command('stringify')
  .alias('str')
  .description('Convert structured blocks back to markdown')
  .option('-f, --format <type:string>', 'Output format (md|json)', {default: 'md'})
  .option('--json', 'Output JSON format')
  .option('-l, --less [patterns:string]', 'Less content matching regex patterns', { collect: true })
  .option('-o, --only [patterns:string]', 'Only content matching regex patterns', { collect: true })
  .arguments(PIPED)
  .action(async (options) => {
    const { keep, fixed, withProps } = LogseqPage.selects(options, config);
    const input = await new Response(Deno.stdin.readable).text();

    if (!input.trim()) {
      console.error("Error: No input provided via stdin");
      Deno.exit(1);
    }

    try {
      const blocks = JSON.parse(input);
      const page = LogseqPage.stringify(blocks, keep, fixed, withProps);
      console.log(page);
    } catch (error) {
      console.error("Error parsing JSON input:", error);
      Deno.exit(1);
    }
  });

program
  .command('seen')
  .description('Filters to seen lines')
  .arguments(PIPED);

program
  .command('exists')
  .description('Filters paths for existing files')
  .arguments(PIPED);

program
  .command('links')
  .description('Extracts links from content')
  .option('-t, --type <type:string>', 'Type of link (md|bare|all)', {default: 'all'})
  .option('--bare', 'Include only bare portion of markdown links')
  .arguments(PIPED)
  .example("List links on a page", `nt page GenAI | nt links`);

program
  .command('terms')
  .description('Extracts terms from [[...]] references in content')
  .option('-t, --type <type:string>', 'Type of link (bracket|tag|all)', {default: 'bracket'})
  .option('--fenced', 'Include terms inside fenced code blocks (stripped by default)')
  .option('--priority', 'Include A/B/C priority markers in the results (filtered by default)')
  .arguments(PIPED)
  .example("List terms referenced in page content", `nt page Boardgames | nt terms`);

program
  .command('fprops')
  .description('Filter property lines from piped content')
  .arguments('<properties...:string>')
  .option('--not', 'Exclude named properties instead of selecting them')
  .option('--list', 'List property values individually, without property names or [[...]] term wrappers')
  .example('Select property lines', 'nt page Developer | nt fprops skills prerequisites')
  .example('Exclude property lines', 'nt page Developer | nt fprops skills prerequisites --not')
  .example('List property values', 'nt page Developer | nt fprops skills --list')
  .example('List remaining property values', 'nt page Developer | nt fprops skills prerequisites --not --list');

program
  .command('section')
  .arguments('[tag:string]')
  .option('--tag <tag:string>', 'Tag whose pages form the section')
  .option('--title <title:string>', 'Optional heading for the tagged-page list')
  .option('--no-page', 'Do not include the page named by the tag')
  .description('Render descriptions of stdin terms, or include a tag page and list its tagged pages')
  .example('List roles', 'nt section Hat --title Roles')
  .example('List skills without their introductory page', 'nt section Skill --title Skills --no-page')
  .example('Render a page\'s skill terms', 'nt page Developer | nt fprops skills --list | nt section --title Skills --no-page');

program
  .command('sections')
  .description('Filter content by Markdown section names')
  .option('--only [sections:string]', 'Keep only the named sections', {collect: true})
  .arguments(PIPED)
  .example("Show only the Style section", "nt page Soul | nt sections --only Style");

program
  .command('clean')
  .description('UTF-8 stdin to cleaned stdout; optional rule names; diagnostics on stderr; see nt clean --help')
  .arguments('[rules...:string]');

program
  .command('dirty')
  .description('UTF-8 stdin check: exit 0 clean, 1 suspect, 2 failure; optional rule names; see nt dirty --help')
  .arguments('[rules...:string]')
  .example('Check text', 'nt page Coding | nt dirty')
  .example('Check cleaned text', 'nt page Coding | nt clean | nt dirty');

program
  .command(
    "config",
    new Command()
      .description("Show configuration")
      .action(function(){
        this.showHelp();
      })
      .command("file", new Command()
        .description("Show the path to the config file")
        .example("Display config", `nt config file | xargs cat`)
        .action(function(){
          console.log(NOTE_CONFIG);
        }))
      .command("repo", new Command()
        .description("Show the path to the Logseq repo")
        .action(function(){
          console.log(config.logseq.repo);
        })));

if (import.meta.main) {
  if (Deno.args.length === 0) {
    program.showHelp();
    abort();
  } else {
    // `tasks`/`blocks` own --agent/--human as audience flags (specs/tasks.md D3);
    // the legacy filter-table alias applies to the other commands only.
    const audienceNative = ['tasks', 'blocks'].includes(Deno.args[0] ?? '');
    const replacing = {
      "--swap" : "--heading=0",
      "--json" : "--format=json",
      "--md" : "--format=md",
      ...(audienceNative ? null : { "--agent" : "--less", "--human" : "--only" })
    }
    await program.parse(Deno.args.map(arg => replacing[arg] ?? arg));
  }
}
