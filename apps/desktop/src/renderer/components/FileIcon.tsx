// The coloured icons beside file and folder names, chosen from the name alone.
const files = import.meta.glob<string>(
  [
    "../../../node_modules/material-icon-theme/icons/{file,typescript,typescript-def,react,react_ts,javascript,test-ts,test-js,test-jsx,css,sass,less,html,json,yaml,toml,xml,markdown,readme,license,changelog,git,nodejs,npm,bun,yarn,pnpm,tsconfig,jsconfig,vite,python,rust,go,java,kotlin,c,cpp,h,hpp,csharp,php,ruby,swift,lua,dart,vue,svelte,astro,console,powershell,docker,image,svg,video,audio,font,pdf,zip,database,table,lock,tune,settings,eslint,prettier,tailwindcss,next,graphql,prisma,makefile,cmake,log,document,key,terraform,zig,elixir,haskell,scala,r,jupyter,editorconfig,playwright,vitest,jest,exe,gradle}.svg",
    "../../../node_modules/material-icon-theme/icons/{folder,folder-src,folder-components,folder-public,folder-test,folder-docs,folder-node,folder-scripts,folder-config,folder-github,folder-images,folder-lib,folder-dist,folder-app,folder-packages,folder-content,folder-api,folder-utils,folder-css,folder-hook,folder-server,folder-database,folder-views,folder-routes}{,-open}.svg",
  ],
  { eager: true, query: "?url", import: "default" },
);
const urls = Object.fromEntries(Object.entries(files).map(([path, url]) => [path.slice(path.lastIndexOf("/") + 1, -4), url]));

const list = (text: string) => Object.fromEntries(text.trim().split(/\s+/).map((pair) => pair.split("=") as [string, string]));

const NAMES: Record<string, string | undefined> = list(`
  package.json=nodejs package-lock.json=npm .npmrc=npm bun.lock=bun bun.lockb=bun bunfig.toml=bun yarn.lock=yarn pnpm-lock.yaml=pnpm pnpm-workspace.yaml=pnpm jsconfig.json=jsconfig
  dockerfile=docker docker-compose.yml=docker compose.yml=docker .dockerignore=docker makefile=makefile cmakelists.txt=cmake .gitignore=git .gitattributes=git .gitmodules=git .editorconfig=editorconfig
  license=license license.md=license license.txt=license readme.md=readme readme=readme changelog.md=changelog cargo.toml=rust cargo.lock=rust go.mod=go go.sum=go requirements.txt=python pyproject.toml=python`);
const STARTS: [RegExp, string][] = [
  [/^tsconfig.*\.json$/, "tsconfig"], [/^vite\.config\./, "vite"], [/^vitest\.config\./, "vitest"], [/^jest\.config\./, "jest"], [/^playwright\.config\./, "playwright"], [/^next\.config\./, "next"], [/^tailwind\.config\./, "tailwindcss"],
  [/^(\.eslintrc|eslint\.config)/, "eslint"], [/^(\.prettierrc|prettier\.config)/, "prettier"], [/^\.env/, "tune"], [/\.(test|spec)\.tsx?$/, "test-ts"], [/\.(test|spec)\.jsx$/, "test-jsx"], [/\.(test|spec)\.[cm]?js$/, "test-js"], [/\.d\.ts$/, "typescript-def"],
];
const ENDS: Record<string, string | undefined> = list(`
  ts=typescript mts=typescript cts=typescript tsx=react_ts js=javascript mjs=javascript cjs=javascript jsx=react css=css scss=sass sass=sass less=less html=html htm=html json=json jsonc=json yml=yaml yaml=yaml toml=toml xml=xml
  md=markdown mdx=markdown py=python rs=rust go=go java=java kt=kotlin kts=kotlin gradle=gradle c=c cc=cpp cpp=cpp h=h hpp=hpp cs=csharp php=php rb=ruby swift=swift lua=lua dart=dart vue=vue svelte=svelte astro=astro
  sh=console bash=console zsh=console bat=console cmd=console ps1=powershell png=image jpg=image jpeg=image gif=image webp=image ico=image bmp=image avif=image svg=svg mp4=video mov=video webm=video mp3=audio wav=audio ogg=audio
  woff=font woff2=font ttf=font otf=font pdf=pdf zip=zip gz=zip tar=zip rar=zip 7z=zip sql=database db=database sqlite=database csv=table tsv=table xlsx=table lock=lock ini=settings cfg=settings conf=settings graphql=graphql gql=graphql
  prisma=prisma log=log txt=document pem=key key=key tf=terraform zig=zig ex=elixir exs=elixir hs=haskell scala=scala r=r ipynb=jupyter exe=exe dll=exe`);
const FOLDERS: Record<string, string | undefined> = list(`
  src=src source=src components=components public=public static=public test=test tests=test __tests__=test spec=test e2e=test docs=docs doc=docs node_modules=node scripts=scripts bin=scripts config=config .config=config .github=github images=images img=images assets=images
  lib=lib libs=lib dist=dist build=dist out=dist app=app apps=app packages=packages content=content pages=views views=views screens=views routes=routes api=api utils=utils util=utils helpers=utils styles=css css=css hooks=hook server=server backend=server db=database database=database migrations=database`);

export function iconFor(name: string, folder = false, open = false): string {
  const n = name.toLowerCase();
  if (folder) return `folder${FOLDERS[n] ? `-${FOLDERS[n]}` : ""}${open ? "-open" : ""}`;
  return (Object.hasOwn(NAMES, n) ? NAMES[n] : undefined) ?? STARTS.find(([pattern]) => pattern.test(n))?.[1] ?? ENDS[n.slice(n.lastIndexOf(".") + 1)] ?? "file";
}

export const FileIcon = ({ name, folder, open }: { name: string; folder?: boolean; open?: boolean }) => <img src={urls[iconFor(name, folder, open)]} width={16} height={16} alt="" draggable={false} />;
