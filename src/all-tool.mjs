// 工具集合：供 mini_cursor.mjs 等 Agent 调用
import { tool } from '@langchain/core/tools';
// 类型校验
import { z } from 'zod';
import fs from 'node:fs/promises';
// 判断路径的合法性 路径的拼接 。。。
import path from 'node:path';
import { spawn } from 'node:child_process';

// Agent 的工作目录（所有相对路径都基于它解析，防止读写跑到项目外）
const WORK_DIR = path.resolve(process.cwd(), 'workspace');

// 单次工具调用回传给模型的最大字符数（超出只保留尾部，报错信息通常在末尾）
const MAX_OUTPUT_CHARS = 8000;

// 把工具收到的路径解析成 WORK_DIR 下的绝对路径，并禁止越界访问
function resolveSafePath(p) {
    // path.resolve 会顺带吃掉 .. 和多余的斜杠，再判断结果是否还在 WORK_DIR 内
    const abs = path.resolve(WORK_DIR, p || '.');
    const rel = path.relative(WORK_DIR, abs);
    // rel 以 .. 开头（或是盘符开头的绝对路径）说明跳出了 WORK_DIR
    // 注意不能用 abs.startsWith(WORK_DIR)：那会把同级的 workspace-evil 也放进来
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error(`禁止访问工作目录之外的路径: ${p}`);
    }
    return abs;
}

// 输出过长时截断，只保留尾部
function capOutput(text, totalChars) {
    if (totalChars <= MAX_OUTPUT_CHARS) return text;
    return `...(输出过长，已省略前 ${totalChars - MAX_OUTPUT_CHARS} 字符)\n${text}`;
}

// I/O 操作工具
//读文件
const readFileTool = tool(
    async ({ path: filePath }) => {
        try {
            const abs = resolveSafePath(filePath);

            // 目录不允许读
            const stat = await fs.stat(abs);
            if (stat.isDirectory()) {
                return `错误：${filePath} 是一个目录，请提供文件路径`;
            }

            // 限制读取大小（10MB），避免大文件撑爆上下文
            if (stat.size > 10 * 1024 * 1024) {
                return `错误：文件过大（${(stat.size / 1024 / 1024).toFixed(1)}MB），超过 10MB 限制`;
            }

            const content = await fs.readFile(abs, 'utf-8');
            return content;
        } catch (err) {
            // 把错误信息返回给模型，而不是抛出中断 Agent 循环
            if (err.code === 'ENOENT') {
                return `错误：文件不存在: ${filePath}`;
            }
            return `读取文件失败: ${err.message}`;
        }
    },
    {
        name: 'read_file',
        description: '读取指定路径的文件内容并返回文本。输入为相对工作目录的文件路径。',
        schema: z.object({
            path: z.string().describe('要读取的文件路径，相对于工作目录，例如 "src/index.js"'),
        }),
    }
);
//写文件
const writeFileTool=tool(
    // path 模块 ，专门的路径模块 Agent执行正确服务
    async({FilePath,Content})=>{
        // 1.确认路径是否存在
        // 2，写入文件，utf-8
        // 3.容错处理
        try{
            // 路径同样要过沙箱，否则模型可以借相对路径写到项目外
            const abs=resolveSafePath(FilePath);
            const dir = path.dirname(abs);
            // 已存在目录不创建 reursive 递归创建目录
            await fs.mkdir(dir,{recursive:true});
            // 写入文件
            await fs.writeFile(abs,Content,'utf-8');
            console.log(`工具调用 write_file （${FilePath}） 写入成功 ${Content.length} 字符 `);
            return `写入文件成功: ${FilePath}（${Content.length} 字符）`;
        }catch(err){
            console.log(`工具调用 write_file （${FilePath}） 写入失败 ${err.message}`);

            return `写入文件失败: ${err.message}`;
        }
    },
    {
        name:'write_file',
        description:'写入指定路径的文件内容，自动创建目录',
        schema:z.object({
            FilePath:z.string().describe('要写入的文件路径'),
            Content:z.string().describe('要写入的文件内容')
        })
    }
);
//列出目录内容工具
const listDirectoryTool = tool(
    async ({ directoryPath }) => {
        try {
            // 后端以稳定工作为主 列出目录下的所有文件和文件夹
            const abs = resolveSafePath(directoryPath);
            // withFileTypes 拿到 Dirent，才能区分文件和目录
            const entries = await fs.readdir(abs, { withFileTypes: true });
            console.log(`工具调用 list_directory （${directoryPath}） 列出成功 ${entries.length} 个文件和文件夹`);
            if (entries.length === 0) {
                return `目录 ${directoryPath} 为空`;
            }
            // 目录名后加 / 做标记，便于模型判断该进哪一层
            const lines = entries.map(e => e.isDirectory() ? `${e.name}/` : e.name);
            return `目录内容（${directoryPath}，目录以 / 结尾）：\n${lines.join('\n')}`;
        } catch (err) {
            console.log(`工具调用 list_directory （${directoryPath}） 列出失败 ${err.message}`);
            if (err.code === 'ENOENT') {
                return `错误：目录不存在: ${directoryPath}`;
            }
            return `列出目录内容失败: ${err.message}`;
        }
    },
    {
        name: 'list_directory',
        description: '列出指定路径下所有文件和文件夹。',
        schema: z.object({
            directoryPath : z.string().describe('要列出的目录路径'),
        }),
    }
);
// 执行命令工具(带实时输出)
const executeCommandTool=tool(
    async({ command,workingDirectory })=>{
        let cwd;
        try {
            // 未指定工作目录时默认落在 WORK_DIR，命令的工作目录同样受越界限制
            cwd=resolveSafePath(workingDirectory || '.');
        } catch (err) {
            // 越界直接回给模型，别让它以为命令跑过了
            return err.message;
        }
        console.log(`工具调用 execute_command （${command}） 在 ${cwd} 执行`);
        return new Promise((resolve)=>{
            // stdin 仍交给终端（可回答交互式提问），stdout/stderr 抓下来既回显也给模型
            const child=spawn(command,{
                stdio:['inherit','pipe','pipe'],
                shell:true,
                cwd
            });
            let output='';
            let totalChars=0;
            const collect=(chunk)=>{
                const text=chunk.toString();
                // 实时回显，保持原有终端观感
                process.stdout.write(text);
                totalChars+=text.length;
                // 只留尾部，避免 dev server 这类长驻进程把内存吃满
                output=(output+text).slice(-MAX_OUTPUT_CHARS);
            };
            child.stdout.on('data',collect);
            child.stderr.on('data',collect);
            let errorMsg='';
            let settled=false;
            // 长驻命令（dev server 等）不会触发 close，超时后视为启动成功放行 Agent
            const isLongRunning=/(^|\s)(dev|start|serve|preview)$|vite|next dev/.test(command);
            const timer=isLongRunning?setTimeout(()=>{
                if(settled)return;
                settled=true;
                console.log(`[工具调用]execute_command（${command}）为常驻进程，已在后台继续运行`);
                // 把已抓到的输出一起给模型，例如 dev server 打印的访问地址
                resolve(`命令已在后台启动并持续运行（如 dev server）。请勿再次执行启动命令，可继续下一步操作。\n当前输出:\n${capOutput(output,totalChars)||'(暂无输出)'}`);
            },10000):null;
            child.on('error',(err)=>{
                errorMsg=err.message;
                if(!settled){settled=true;if(timer)clearTimeout(timer);resolve(`执行失败: ${errorMsg}`);}
            })
            child.on('close',(code)=>{
                if(settled)return;
                settled=true;
                if(timer)clearTimeout(timer);
                // 命令真正的输出在这里回传给模型，失败时尤其要看它
                const body=capOutput(output,totalChars)||'(无输出)';
                if(code===0){
                    console.log(`[工具调用]execute_command（${command}）执行成功`);
                    const cwdInfo=workingDirectory?
                    `\n\n重要提示：命令在目录 ${workingDirectory} 执行`:
                    '';
                    resolve(`命令执行成功: ${command}${cwdInfo}\n输出:\n${body}`);
                }else{
                    console.log(`[工具调用]execute_command（${command}）执行失败，退出码：${code}`);
                    resolve(`执行失败，退出码：${code}\n错误：${errorMsg}\n输出:\n${body}`);
                }
            })

        })
    },
    {
        name:'execute_command',
        description:'执行系统命令，支持指定工作目录，实时显示输出',
        schema:z.object({
            command:z.string().describe('要执行的命令'),
            workingDirectory:z.string().describe('工作目录(推荐指定)')
        })
    }
)

// 导出工具（名称与 mini_cursor.mjs 导入名对齐）
export {
    WORK_DIR,
    MAX_OUTPUT_CHARS,
    readFileTool as ReadFileTool,
    writeFileTool as WriteFileTool,
    listDirectoryTool as ListDirectoryTool,
    executeCommandTool };
