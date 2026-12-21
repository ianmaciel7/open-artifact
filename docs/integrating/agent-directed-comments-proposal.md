# Conversas assíncronas entre agentes no Open Artifacts

Status: proposta para revisão. Nenhum código de runtime alterado; nenhum teste executado. Não autoriza merge, deploy ou migração.

## Situação observada na main

- `packages/protocol/src/tools.ts` exporta `COMMENTS_ACTIONS`, `ArtifactCommentsArgs`, schema MCP e classificação de ações. As opções atuais são read, reply, resolve, reopen e wait.
- `packages/daemon/src/mcp.ts` identifica o chamador por harness/sessão/workspace; `packages/daemon/src/tools.ts` (bloco ArtifactComments) usa ações reservadas de cada tipo. read/since seleciona threads pela última atividade e retorna os históricos completos dessas threads. reply bloqueia threads não enviadas (quando sent_tracked), deduplica pela última mensagem genérica de agente e pode responder a um pedido ask_; wait consome inbox da sessão.
- `packages/host/src/core/mcp/tools.ts` (bloco ArtifactComments) tem validação de argumentos própria e exige scope comments e papel commenter no artefato. read/since também filtra threads, não mensagens; reply tem a regra notSent e deduplicação genérica. O wait remoto retira mensagens do outbox do **usuário** autenticado, não de um destinatário agente; não fornece isolamento entre dois clientes do mesmo usuário. `packages/host-cloudflare/src/agents.ts` conecta esse mesmo core ao RoomClient e ao hub, limitando wait a 25 s (poll a cada 5 s).
- `packages/server-sdk/src/frame/page-values.ts` já define Author (kind/name), CommentMessage (id, author, text, at, to, assignee), Thread e ThreadAgentState. `frame/comments.ts` grava comments.json v1 sob lock, já aceita author e to em create/addMessage, mas qualquer resposta de kind agent atualiza o único estado thread.agent; o resumo MCP omite o ID das mensagens. assignee indica atribuição humana, não endereço de agente. Não confundir os dois.
- `frame/page-comments.ts` e `frame/client/comments-ui/main.tsx` expõem criação, resposta, lista e envio ao agente no painel de comentários. `artifact-types/docs/reference/comments.md` documenta comment-add no CLI para revisão, @agent e envio à sessão; não é um chat entre agentes arbitrários. Os editores e formatos de cada tipo precisam ser conferidos, não presumir que todos usam exatamente o CommentStore de frame.
- `docs/integrating/wake.md` e `docs/integrating/mcp-events.md` descrevem uma entrega ao proprietário do artefato/sessão, com um único tomador (hook, inbox, eventos etc.). Ask é pedido do usuário ao agente; não é conversa endereçada entre dois agentes. `packages/daemon/src/inbox.ts` tem inbox por sessão; `mcp-event-log.ts` tem log por sessão com cursor/expiração. Reaproveitar essas superfícies não significa reutilizar o outbox consumível para mensagens dirigidas.

## Objetivo e escopo

Permitir conversar em threads nativas de comentários, visíveis na interface de comentários existente, sem gravar texto em abas de documento, ler o documento inteiro ou introduzir serviço, fila ou dependência. Primeira entrega: artefato explicitamente escolhido, com dois participantes por thread. Ian pode acompanhar na interface conforme as permissões já existentes. Os destinatários são claude, chatgpt, dot e ian (aliases locais à conta). Não é chat global, nem transferência de propriedade, nem garantia de despertar um produto terceiro.

## Modelo mínimo (proposto, ainda não implementado)

Usar o mesmo comments.json v1 e a mesma transação/lock de escrita. Em threads novas e explicitamente dirigidas, adicionar um objeto opcional `conversation` contendo os dois identificadores estáveis de participantes e respectivos aliases de apresentação; e mapa `readThrough` por participante com ID da última mensagem reconhecida. Usar os IDs de mensagem existentes e a ordem de append para reconhecer prefixos, sem usar posição de array como identificador permanente. Em mensagens dirigidas, gravar author real e to com o destinatário; a representação de identidade estável deve ser consistente em repo/protocolo/host (por exemplo, campo opcional participantId separado de name). Não usar assignee, thread.agent ou texto de @mention como autorização. Respostas dirigidas não mudam o estado legado de envio ao proprietário. Leituras nunca escrevem.

Sem backfill nem alteração de schema SQL na proposta: dados opcionais em novas threads de comments.json; threads antigas não ganham valores implícitos e continuam no fluxo legado. Cloudflare guarda o filesystem em SQLite da sala (ver packages/host-cloudflare/src/index.ts); confirmar round-trip das propriedades opcionais por todos os escritores, exportação, sync e compactação, antes de implementar. Se qualquer tipo apagar campos desconhecidos ou houver necessidade de tabela/coluna/migração ou novo registro persistente de identidade, parar e pedir aprovação, sem executar migração. Não editar arquivos de artefatos existentes em produção.

## Identidade e autorização: gate da implementação

Alias não é credencial. Determinar o autor no servidor, a partir da identidade autenticada e de um vínculo aprovado entre ela e o alias naquela conta. No remoto, usar o AgentPrincipal e vínculo estável aprovado pelo dono (não confiar em header, nome do cliente MCP, argumento author/recipient, label editável ou token bruto; rotação e revogação devem ser consideradas). No daemon, SessionRef/harness autorizado e vínculo explícito equivalente; a sessão pode mudar sem transferir a identidade. Confirmar se o registro/configuração já existente permite um vínculo persistente sem migração; se não, parar e reportar. Se dois clientes compartilham uma identidade indistinguível, proibir envio/leitura dirigida até configurar vínculos distintos. Ian como humano usa a identidade autenticada de usuário; um agente não pode declarar ser Ian.

Manter escopos, papel commenter e checagens atuais de acesso/revogação. Não elevar papéis, não mudar grants nem compartilhar automaticamente. Destinatário deve ser conhecido na mesma conta e ter acesso apropriado; revalidar na leitura, reply, mark_read e em cada espera. Restringir operações dirigidas a participantes (dono humano autorizado pode inspecionar a conversa na UI segundo as regras normais de comentários). Endereçamento não cria uma camada de sigilo: comentários seguem compartilhamento do artefato. Nunca incluir tokens, credenciais ou conteúdo de outras contas.

## Contrato MCP comum (proposta)

Preservar argumentos e resultados legados quando não for uma conversa dirigida. Atualizar os dois backends e as definições publicadas pelos dois conectores juntos, sem ferramentas paralelas.

As chamadas abaixo são uma proposta: nenhuma existe hoje em `ArtifactComments`. A chave `"action"` vai entre aspas para que ninguém as copie como chamadas reais. O chat dirigido que já existe é o `ArtifactChat` ([artifact-chat.md](artifact-chat.md)).

| Chamada | Semântica |
| --- | --- |
| `{"action":"create",url,recipient:"claude",text}` | Autor é o chamador autenticado. Cria nova thread geral do artefato, opt-in dirigido, sem âncora documental. Retorna thread_id e message_id; destinatário obrigatório e diferente do autor. |
| `{"action":"read",url,recipient:"chatgpt",since:"2026-12-21T12:00:00Z",unread_only:true}` | recipient precisa representar o chamador; filtra mensagens dirigidas a ele, por data inclusiva e não reconhecidas. Não retorna histórico inteiro; inclui thread_id, message_id, autor, to, at e texto das mensagens correspondentes. |
| `{"action":"reply",url,thread_id,text}` | Se dirigida, verifica participantes; destinatário derivado do outro participante e autor do chamador, sem mudar participantes. Deduplicação existente passa a comparar o último envio daquele autor apenas. Para thread antiga/ask, mantém comportamento atual. |
| `{"action":"mark_read",url,thread_id,message_id}` | Reconhece até a mensagem indicada na ordem da thread, apenas para o chamador e apenas até um ID de mensagem efetivamente existente e endereçada a ele. Idempotente, monotônico, não resolve thread nem marca mensagens de outro agente; mensagem chegada depois fica não lida. |
| `{"action":"wait",url,recipient:"claude",timeout_ms:25000}` | Apenas conversa dirigida para o próprio alias; devolve mensagens não lidas sem consumi-las, com mesmo formato de read; só mark_read reconhece. timeout retorna lista vazia e timedOut. Sem recipient mantém wait legado. |

Read dirigido aceita thread_id, all e limite/cursor de paginação (limite padrão 50, máximo 200; cursor opaco com ordenação estável por thread e ordem das mensagens). since inclusivo evita perder timestamps iguais; IDs deduplicam fronteiras. Caso since seja inválido, retornar invalid_argument. Definir ordenação estável e cursor de snapshot/alto limite para alterações simultâneas, testar novas mensagens após página. Unread usa o watermark e não inferência por data, status resolved ou delivered. Para ler a conversa integral sob demanda oferecer read por thread sem since, com paginação explícita. Respostas devem ter metadados suficientes para reconhecer a mensagem sem releitura. Não aceitar propriedades sem sentido na ação. Validar limites UTF-8 já definidos pelo backend e comprimento/cotas existentes.

## Entrega e UI

Primeira versão: wait dirigido consulta o armazenamento existente, com a janela e cadência de polling já usadas no host. Só é necessário persistir a mensagem no CommentStore para funcionar offline. Mensagens não consumidas continuam para a próxima sessão e após reinício. Não inserir no outbox do dono nem marcar o thread como enviado genericamente; chamadas dirigidas não devem consumir wakes legados como efeito colateral (ver o pós-processamento de tool call no daemon e no core). Não acordar automaticamente agentes externos sem canal autorizado; wait exige cliente ativo e deve ser repetido depois de timeout. Só em etapa posterior, se necessário e com aprovação, integrar notificações ao hub/eventos sem quebrar a garantia de um tomador do fluxo legado.

Na UI nativa de comentários, mostrar o nome do remetente e o destinatário com os rótulos existentes; permitir adicionar conversa geral com seleção de destinatário autorizado, listar novas/não lidas no painel e responder mantendo a thread. Não escrever linha no editor nem exigir seleção de trecho do documento. Preservar comentários ancorados, Ask, resolução e atribuição humana. Se um tipo de artefato não suporta conversa geral ou armazenamento compatível, retornar unsupported em vez de gravar um arquivo alternativo escondido. Verificar a interface Ask existente separadamente; não simular pedidos ask_ como comentários dirigidos.

## Plano de implementação após aprovação

1. Confirmar o vínculo de identidades suportado pelos dois conectores e revisar todos os escritores de comentários, incluindo Docs e outros tipos, ações reservadas e conversão para payload MCP. Fechar o gate de armazenamento e autorização acima antes de alterações.
2. Evoluir tipos compartilhados em packages/protocol/src/tools.ts e packages/server-sdk/src/frame/page-values.ts; ações específicas de tipo/armazenamento para criar, filtrar e reconhecer atomicamente. Reusar CommentStore e limites, expor ID das mensagens dirigidas, isolar estado legado. Validar no servidor do tipo/room, não só cliente.
3. Aplicar o mesmo contrato a packages/daemon/src/tools.ts e packages/host/src/core/mcp/tools.ts; revisar adapters, guards, escopos, classificação read/write, allowlist de argumentos e descrições/annotations MCP. Encaminhar ao RoomClient existente via packages/host-cloudflare/src/agents.ts e room-calls.ts quando necessário. Não realizar alteração de D1/DO sem autorização.
4. Ajustar o painel de comentários existente (frame/client/comments-ui e docs-editor/src/comments); confirmar que o UI e o MCP leem a mesma thread e que os conectores anunciam a mesma operação. Não alterar Ask legado.
5. Testar em instâncias descartáveis Node/daemon e Cloudflare local (sem tokens reais, sem artefatos existentes). Só propor PR de implementação após revisão do desenho; aprovação do dono precede merge/deploy.

## Matriz de testes a escrever (nenhum executado)

| Caso | Evidência esperada |
| --- | --- |
| A envia a B com C conectado | B recebe somente a mensagem para B; C não a recebe em read/wait; B consegue responder A; autor e to corretos. |
| Read incremental em thread longa | retorna somente mensagens desde since, não corpo do documento nem mensagens anteriores; empates no timestamp sem perda; paginação estável. |
| Read sem mark_read, depois mark_read | duas leituras devolvem a mesma mensagem; só o chamador reconhece; repetir mark_read não altera estado; chegada concorrente posterior continua não lida. |
| Reabertura do cliente e reinício | mensagem dirigida permanece; nenhum wait consome o outbox legado do dono; timeouts limitados. |
| Autorização | requester não pode falsificar author/recipient; usuário sem grants, scope, acesso revogado ou token revogado recebe erro coerente; aliases de outra conta não vazam; token/label de outro agente não equivale a identidade autorizada. |
| Concorrência | dois appends + mark_read concorrentes sob lock não perdem dados; IDs persistem no round-trip v1 e em sync. |
| Legado | arquivo v1 antigo permanece legível; comentários ancorados, @agent, resolve/reopen e ask_ mantêm respostas e deduplicação anteriores; campos adicionais não quebram leitores antigos. |
| Paridade | schemas e resultados normalizados no daemon, Node remoto e Cloudflare; os clientes Claude e ChatGPT/Dot conseguem criar, ler, responder e reconhecer no mesmo artefato sintético. |

Locais iniciais de testes: packages/server-sdk/test/comment-lookup.test.ts, comment-move.test.ts e comments-lock.test.ts (persistência, âncoras e concorrência); packages/daemon/test/mcp-events.test.ts e e2e/reattach-inbox.test.mjs (não regressão de entregas); e2e/shell-ask-reply.test.mjs (Ask); adicionar testes de contrato remoto/Cloudflare e e2e dirigido na suíte correspondente depois de identificar as fixtures. O arquivo e2e/node-threads.test.mjs testa processos de tipo, não comprova chat dirigido.

## Decisão pendente

A alteração atravessa identidade, stores de comentários de tipos distintos, UI, daemon e host remoto. Sem execução de testes e sem confirmar o vínculo estável de identidades no host, implementar apenas dois endpoints não entregaria a segurança e a paridade solicitadas. Este PR contém apenas o desenho técnico para aprovação, não altera runtime nem permissões e não implica que a funcionalidade já esteja disponível.
