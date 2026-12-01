import { z } from "zod";
import type { BrowserElementAttachment } from "@/attachments/types";

const selectionSchema = z.object({
  selector: z.string().min(1).max(1000),
  tag: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/)
    .max(80),
  text: z.string().max(1000),
  outerHTML: z.string().max(4000),
  computedStyles: z
    .record(z.string().max(80), z.string().max(500))
    .refine((value) => Object.keys(value).length <= 20),
  boundingRect: z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().nonnegative(),
    height: z.number().finite().nonnegative(),
  }),
  parentChain: z.array(z.string().max(300)).max(8),
  children: z.array(z.string().max(300)).max(8),
});
export type PreviewElementSelection = z.infer<typeof selectionSchema>;

export function readPreviewSelection(input: {
  event: MessageEvent;
  source: Window | null;
  nonce: string | null;
}): PreviewElementSelection | null {
  if (
    !input.source ||
    !input.nonce ||
    input.event.source !== input.source ||
    input.event.origin !== "null"
  )
    return null;
  const envelope = z
    .object({
      type: z.literal("paseo.preview.selected"),
      nonce: z.literal(input.nonce),
      selection: selectionSchema,
    })
    .safeParse(input.event.data);
  return envelope.success ? envelope.data.selection : null;
}

export function previewFeedbackScope(serverId: string, sessionKey: string): string {
  return `preview-feedback:${encodeURIComponent(serverId)}:${encodeURIComponent(sessionKey)}`;
}

export function createPreviewFeedbackAttachment(input: {
  path: string;
  selection: PreviewElementSelection;
  comment: string;
}): BrowserElementAttachment {
  const comment = input.comment.trim().slice(0, 4000);
  return {
    ...input.selection,
    url: input.path,
    reactSource: null,
    comment,
    formatted: [
      `Local HTML preview: ${input.path}`,
      `Selector: ${input.selection.selector}`,
      `Element: ${input.selection.tag}`,
      `Text: ${input.selection.text}`,
      `HTML: ${input.selection.outerHTML}`,
      `Styles: ${JSON.stringify(input.selection.computedStyles)}`,
      `Bounds: ${JSON.stringify(input.selection.boundingRect)}`,
      `Feedback: ${comment}`,
    ].join("\n"),
  };
}

// Installed before untrusted markup. Its document token is kept in a closure.
export function htmlSelectionBridge(documentToken: string): string {
  const token = JSON.stringify(documentToken).replace(/</g, "\\u003c");
  return `<script>(function() {
    'use strict';
    var token = ${token}, nonce = null, hover = null, previousOutline = '';
    var parentWindow = window.parent;
    var send = parentWindow.postMessage.bind(parentWindow);
    // Bind before page scripts run; later .call/.bind and prototype access are untrusted.
    var stop = Function.prototype.call.bind(Event.prototype.stopImmediatePropagation);
    var prevent = Function.prototype.call.bind(Event.prototype.preventDefault);
    var getData = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'data').get);
    var getSource = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'source').get);
    var getTarget = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(Event.prototype, 'target').get);
    var getKey = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(KeyboardEvent.prototype, 'key').get);
    var NativeElement = Element, escape = CSS.escape;
    document.currentScript.remove();
    window.addEventListener('load', function(e) {
      if (e.isTrusted) send({type:'paseo.preview.ready', documentToken:token}, '*');
    }, {once:true});
    window.addEventListener('pagehide', function(e) {
      if (e.isTrusted) send({type:'paseo.preview.closed', documentToken:token}, '*');
    }, {once:true});
    function clear() {
      if (hover) hover.style.outline = previousOutline;
      hover = null;
    }
    window.addEventListener('message', function(e) {
      if (!e.isTrusted || getSource(e) !== parentWindow) return;
      var data = getData(e);
      if (!data || data.documentToken !== token) return;
      stop(e);
      clear();
      nonce = data.type === 'paseo.preview.select' ? data.nonce : null;
    }, true);
    function selector(el) {
      var parts = [];
      for (var i = 0; el && i < 8; i++, el = el.parentElement) {
        if (el.id) { parts.unshift('#' + escape(el.id)); break; }
        var n = 1, sib = el;
        while (sib = sib.previousElementSibling) if (sib.tagName === el.tagName) n++;
        parts.unshift(el.tagName.toLowerCase() + ':nth-of-type(' + n + ')');
      }
      return parts.join(' > ').slice(0, 1000);
    }
    window.addEventListener('mousemove', function(e) {
      var target = getTarget(e);
      if (!nonce || !e.isTrusted || !(target instanceof NativeElement)) return;
      clear(); hover = target; previousOutline = hover.style.outline;
      hover.style.outline = '2px solid #3b82f6';
    }, true);
    window.addEventListener('keydown', function(e) {
      if (e.isTrusted && getKey(e) === 'Escape' && nonce) {
        var cancelledNonce = nonce; nonce = null; clear();
        send({type:'paseo.preview.cancelled', documentToken:token, nonce:cancelledNonce}, '*');
      }
    }, true);
    window.addEventListener('click', function(e) {
      var target = getTarget(e);
      if (!nonce || !e.isTrusted || !(target instanceof NativeElement)) return;
      var selectedNonce = nonce; nonce = null;
      prevent(e); stop(e); clear();
      var el = target, rect = el.getBoundingClientRect(), styles = {}, cs = getComputedStyle(el);
      ['display','position','color','background-color','font-size','padding','margin','width','height'].forEach(function(p) { styles[p] = cs.getPropertyValue(p).slice(0, 500); });
      var parents = [], parent = el.parentElement;
      while (parent && parents.length < 8) { parents.push(parent.tagName.toLowerCase()); parent = parent.parentElement; }
      send({type:'paseo.preview.selected', nonce:selectedNonce, selection:{
        selector:selector(el), tag:el.tagName.toLowerCase(), text:(el.textContent || '').slice(0,1000),
        outerHTML:el.outerHTML.slice(0,4000), computedStyles:styles,
        boundingRect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},
        parentChain:parents, children:Array.from(el.children).slice(0,8).map(function(c){return c.tagName.toLowerCase();})
      }}, '*');
    }, true);
  })();</script>`;
}
