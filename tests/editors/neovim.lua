local function run()
  local exe = assert(os.getenv("HEME_SERVER"))
  local buf = vim.api.nvim_create_buf(true, false)
  vim.api.nvim_buf_set_name(buf, vim.fn.tempname() .. ".notes")
  vim.api.nvim_set_current_buf(buf)
  vim.bo[buf].filetype = "notes"
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, {"Article 1", "測定 🔬 TODO review"})
  local exit_status
  local id = assert(vim.lsp.start({
    name = 'heme-probe', cmd = { exe }, root_dir = vim.fn.getcwd(),
    on_exit=function(code,signal) exit_status = {code, signal} end,
  },{bufnr=buf}))
  local client = assert(vim.lsp.get_client_by_id(id))
  local function wait(msg, cond)
    assert(vim.wait(5000, cond, 20), msg)
  end
  wait("initialize",function() return client.initialized end)
  assert(client.server_capabilities.textDocumentSync.change == 2, "expected incremental sync")
  wait("open diagnostics",function() return #vim.diagnostic.get(buf) == 1 end)
  local diag = vim.diagnostic.get(buf)[1]
  assert(diag.lnum == 1 and diag.col == #"測定 🔬 " and diag.end_col == #"測定 🔬 TODO", vim.inspect(diag))
  local function at(line,col)
    local text=vim.api.nvim_buf_get_lines(buf,line,line+1,false)[1]
    local character=vim.str_utfindex(text,client.offset_encoding,col,false)
    local reply = assert(client:request_sync("textDocument/hover",{textDocument={uri=vim.uri_from_bufnr(buf)},position={line=line,character=character}},3000,buf))
    assert(not reply.err, vim.inspect(reply))
    return reply.result
  end
  local hover = at(1,diag.col)
  assert(hover and hover.contents.value:match("unfinished"))
  vim.api.nvim_buf_set_text(buf, 1, diag.col, 1, diag.end_col, {"DONE"})
  wait("edit diagnostics",function() return #vim.diagnostic.get(buf)==0 end)
  local empty = at(1,diag.col)
  assert(empty == nil or empty == vim.NIL)
  vim.api.nvim_buf_set_text(buf, 0, 0, 0, 0, { "🔬 TODO", "" })
  wait("multiline edit", function()
    local warning = vim.diagnostic.get(buf)[1]
    return warning and warning.lnum == 0 and warning.col == #"🔬 "
  end)
  print("Neovim",vim.version().major,vim.version().minor,"encoding",client.offset_encoding,"sync",client.server_capabilities.textDocumentSync.change)
  client:stop()
  wait("graceful shutdown",function() return exit_status~=nil end)
  print("exit",vim.inspect(exit_status))
  assert(exit_status[1]==0 and exit_status[2]==0)
end
local ok,err=pcall(run)
if not ok then print(err); vim.cmd("cquit 1") end
vim.cmd("qa!")
