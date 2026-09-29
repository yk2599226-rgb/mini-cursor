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

// 把工具收到的路径解析成 WORK_DIR 下的绝对路径，并禁止越界访问
function resolveSafePath(p) {
    const abs = path.isAbsolute(p) ? p : path.resolve(WORK_DIR, p);
    if (!abs.startsWith(WORK_DIR)) {
        throw new Error(`禁止访问工作目录之外的路径: ${p}`);
    }
    return abs;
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
            const dir = path.dirname(FilePath);
            console.log(dir);
            // 已存在目录不创建 reursive 递归创建目录
            await fs.mkdir(dir,{recursive:true});
            // 写入文件
            await fs.writeFile(FilePath,Content,'utf-8');
            console.log(`工具调用 write_file （${FilePath}） 写入成功 ${Content.length}字节 `);
            return `写入文件成功: ${FilePath}`;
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
            const files = await fs.readdir(directoryPath);
            console.log(`工具调用 list_directory （${directoryPath}） 列出成功 ${files.length} 个文件和文件夹`);
            return `目录内容：\n${files.map(file => file.name).join('\n')}`
            
        } catch (err) {
            console.log(`工具调用 list_directory （${directoryPath}） 列出失败 ${err.message}`);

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
        const cwd = workingDirectory || process.cwd();
        console.log(`工具调用 execute_command （${command}） 在 ${cwd} 执行`);
        return new Promise((resolve,reject)=>{
            const [cmd, ...args]=command.split(' ');
            const child=spawn(cmd,args,{
                stdio:'inherit',
                shell:true,
                cwd
            });
            let errorMsg='';
            let settled=false;
            // 长驻命令（dev server 等）不会触发 close，超时后视为启动成功放行 Agent
            const isLongRunning=/(^|\s)(dev|start|serve|preview)$|vite|next dev/.test(command);
            const timer=isLongRunning?setTimeout(()=>{
                if(settled)return;
                settled=true;
                console.log(`[工具调用]execute_command（${command}）为常驻进程，已在后台继续运行`);
                resolve(`命令已在后台启动并持续运行（如 dev server）。请勿再次执行启动命令，可继续下一步操作。`);
            },10000):null;
            child.on('error',(err)=>{
                errorMsg=err.message;
                if(!settled){settled=true;if(timer)clearTimeout(timer);resolve(`执行失败: ${errorMsg}`);}
            })
            child.on('close',(code)=>{
                if(settled)return;
                settled=true;
                if(timer)clearTimeout(timer);
                if(code===0){
                    console.log(`[工具调用]execute_command（${command}）执行成功`);
                    const cwdInfo=workingDirectory?
                    `\n\n重要提示：命令在目录 ${workingDirectory} 执行`:
                    '';
                    resolve(`命令执行成功${command}${cwdInfo}`);
                }else{
                    console.log(`[工具调用]execute_command（${command}）执行失败，退出码：${code}`);
                    resolve(`执行失败，退出码：${code}\n 错误：${errorMsg}`);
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
    readFileTool as ReadFileTool, 
    writeFileTool as WriteFileTool, 
    listDirectoryTool as ListDirectoryTool, 
    executeCommandTool };