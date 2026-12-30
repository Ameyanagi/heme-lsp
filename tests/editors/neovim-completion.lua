-- Accept a completion with the keyboard in an embedded Neovim. A script run
-- with -l has no main loop, so it cannot keep the completion menu open itself.
local function start(server)
  local buf = vim.api.nvim_get_current_buf()
  vim.o.completeopt = "menuone,noselect,popup"
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, { "Plan", "朝 🔬  終" })
  local id = assert(vim.lsp.start({ name = "completion-fixture", cmd = { server }, root_dir = vim.fn.getcwd() }))
  local client = assert(vim.lsp.get_client_by_id(id))
  assert(vim.wait(5000, function() return client.initialized end, 20), "initialize")
  vim.lsp.completion.enable(true, id, buf)
  -- Record each reply before Neovim applies the list defaults to it.
  _G.replies = {}
  local request = client.request
  client.request = function(self, method, params, handler, bufnr)
    params = vim.deepcopy(params)
    return request(self, method, params, function(err, result, ...)
      _G.replies[method] = { err = err, params = params, result = vim.deepcopy(result) }
      return handler(err, result, ...)
    end, bufnr)
  end
  vim.api.nvim_win_set_cursor(0, { 2, #"朝 🔬 " })
  return client.offset_encoding
end

local function menu()
  local info = vim.fn.complete_info({ "pum_visible", "selected", "items" })
  local shown = info.preview_bufnr
  local labels = vim.tbl_map(function(item) return item.abbr end, info.items)
  return {
    open = info.pum_visible == 1, selected = info.selected, labels = labels,
    docs = shown and table.concat(vim.api.nvim_buf_get_lines(shown, 0, -1, false), "\n") or "",
  }
end

local child
local function call(fn, ...)
  return vim.rpcrequest(child, "nvim_exec_lua", "return loadstring(...)(select(2, ...))", { string.dump(fn), ... })
end

local function run()
  local server = assert(os.getenv("HEME_COMPLETION_SERVER"))
  child = vim.fn.jobstart({ vim.v.progpath, "--embed", "--headless", "-u", "NONE", "-i", "NONE", "-n" }, { rpc = true })
  assert(child > 0, "embedded Neovim did not start")
  local function wait(msg, cond)
    assert(vim.wait(5000, cond, 20), msg)
  end
  local function keys(text) vim.rpcrequest(child, "nvim_input", text) end
  local function lines() return vim.rpcrequest(child, "nvim_buf_get_lines", 0, 0, -1, false) end
  local function becomes(msg, expected)
    if not vim.wait(5000, function() return vim.deep_equal(lines(), expected) end, 20) then
      error(msg .. ": " .. vim.inspect(lines()))
    end
  end
  local encoding = call(start, server)

  -- The document is never saved, and the request follows the typed text.
  keys("ime<C-x><C-o>")
  wait("completion menu", function() return call(menu).open end)
  assert(vim.deep_equal(call(menu).labels, { "mean", "measure", "memo", "method" }), vim.inspect(call(menu)))
  keys("<C-n><C-n>")
  wait("documentation of the selected item", function()
    local now = call(menu)
    return now.selected == 1 and now.docs:find("Insert the **measure** template 📘", 1, true)
  end)
  keys("<C-y>")
  becomes("accepted item", { "Plan", "朝 🔬 測定 🔬: value ± error 終" })
  -- Neovim selects a placeholder with queued keys, so wait before typing.
  local function selected(text)
    wait("placeholder " .. text, function()
      return call(function()
        if vim.fn.mode() ~= "s" then return "" end
        return table.concat(vim.fn.getregion(vim.fn.getpos("v"), vim.fn.getpos(".")), "\n")
      end) == text
    end)
  end
  selected("value")
  keys("12<Tab>")
  selected("error")
  keys("3")
  becomes("both placeholders", { "Plan", "朝 🔬 測定 🔬: 12 ± 3 終" })

  local replies = call(function() return _G.replies end)
  local list = replies["textDocument/completion"].result
  local first = vim.str_utfindex("朝 🔬 ", encoding)
  assert(vim.deep_equal(list.itemDefaults, {
    editRange = { start = { line = 1, character = first }, ["end"] = { line = 1, character = first + 2 } },
    insertTextFormat = 2,
  }), vim.inspect(list.itemDefaults))
  -- Neovim does not declare applyKindSupport, so each item has all of its data.
  assert(list.applyKind == nil)
  for _, item in ipairs(list.items) do
    assert(item.textEdit == nil and item.textEditText and item.data.revision and item.documentation, vim.inspect(item))
  end
  local resolve = replies["completionItem/resolve"]
  assert(resolve.params.label == "measure" and vim.deep_equal(resolve.params.data, list.items[2].data), vim.inspect(resolve))
  -- Known gap: Neovim inserts the selected word before it resolves the item, so
  -- Heme treats the offer as stale and the lazy "#measure" line is lost. If this
  -- starts to succeed, expect that line in the buffer above.
  assert(resolve.err and resolve.err.code == -32801 and resolve.result == nil, vim.inspect(resolve))
  print("Neovim completion passed", encoding, "itemDefaults", table.concat(vim.fn.sort(vim.tbl_keys(list.itemDefaults)), ", "), "lazy edit rejected", resolve.err.code)
end

local ok, err = pcall(run)
if child and child > 0 then
  pcall(vim.rpcnotify, child, "nvim_command", "qa!")
  if vim.fn.jobwait({ child }, 5000)[1] == -1 then vim.fn.jobstop(child) end
end
if not ok then print(err); vim.cmd("cquit 1") end
vim.cmd("qa!")
