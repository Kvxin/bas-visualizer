/**
 * Minimal jQuery ($) compatibility shim required by bilibili/bas (bas.js).
 * bas.js only calls $(html)[0], $.extend({}, obj), and $.extend(true, {}, obj).
 */
(function (global) {
  "use strict";

  if (typeof global.$ === "function" && typeof global.$.extend === "function") {
    return;
  }

  function isPlainObject(obj) {
    if (!obj || typeof obj !== "object") return false;
    var proto = Object.getPrototypeOf(obj);
    return proto === Object.prototype || proto === null;
  }

  function $(input) {
    if (typeof input === "string") {
      var tpl = document.createElement("template");
      tpl.innerHTML = input.trim();
      var result = [];
      for (var i = 0; i < tpl.content.childNodes.length; i++) {
        if (tpl.content.childNodes[i].nodeType === 1) {
          result.push(tpl.content.childNodes[i]);
        }
      }
      return result;
    }
    if (input && input.nodeType) {
      return [input];
    }
    if (Array.isArray(input)) {
      return input;
    }
    return [];
  }

  $.extend = function () {
    var i = 1;
    var length = arguments.length;
    var deep = false;
    var target = arguments[0] || {};

    if (typeof target === "boolean") {
      deep = target;
      target = arguments[i] || {};
      i++;
    }

    if (typeof target !== "object" && typeof target !== "function") {
      target = {};
    }

    for (; i < length; i++) {
      var options = arguments[i];
      if (options == null) continue;

      for (var name in options) {
        if (!Object.prototype.hasOwnProperty.call(options, name)) continue;
        var src = target[name];
        var copy = options[name];
        if (target === copy) continue;

        if (deep && copy && (isPlainObject(copy) || Array.isArray(copy))) {
          var clone;
          if (Array.isArray(copy)) {
            clone = src && Array.isArray(src) ? src : [];
          } else {
            clone = src && isPlainObject(src) ? src : {};
          }
          target[name] = $.extend(deep, clone, copy);
        } else if (copy !== undefined) {
          target[name] = copy;
        }
      }
    }

    return target;
  };

  global.$ = $;
  if (typeof global.jQuery === "undefined") {
    global.jQuery = $;
  }
})(typeof window !== "undefined" ? window : globalThis);
