import { Lightbulb, PenTool, QrCode, Smartphone, Type } from 'lucide-react';

export function GuideTab() {
  const tips = [
    {
      icon: QrCode,
      title: '1. QR Code identifica a prova automaticamente',
      text: 'Cada cartão A5 impresso traz um QR Code central exclusivo. Ao apontar a câmera, o sistema reconhece a avaliação e carrega o gabarito correspondente sem precisar procurar manualmente.',
    },
    {
      icon: Type,
      title: '2. Nome e questões abertas em letra de fôrma',
      text: 'Oriente os alunos a preencherem o nome (16 caixas) e as respostas abertas (32 caixas) usando LETRA MAIÚSCULA DE FÔRMA, colocando um caractere por quadrículo.',
    },
    {
      icon: PenTool,
      title: '3. Preenchimento firme das bolinhas',
      text: 'Nas questões objetivas, oriente o aluno a pintar todo o círculo com caneta esferográfica preta ou azul escura. Evite riscos leves ou marcações fora da borda.',
    },
    {
      icon: Lightbulb,
      title: '4. Mesa plana e boa iluminação',
      text: 'Fotografe o cartão apoiado em uma superfície contrastante e bem iluminada, evitando sombras sobre o QR Code ou sobre as colunas de alternativas.',
    },
    {
      icon: Smartphone,
      title: '5. Crie no computador e corrija no celular',
      text: 'Entre com o mesmo usuário e senha no computador e no celular. Tudo o que você configurar e imprimir no desktop fica disponível na hora para corrigir na sala de aula.',
    },
  ];

  return (
    <div className="bg-white rounded-xl p-6 border border-slate-200 space-y-6">
      <div className="border-b border-slate-100 pb-4">
        <h1 className="text-lg font-extrabold text-slate-900">
          Guia rápido para máxima precisão na leitura óptica
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Boas práticas ao imprimir os cartões-resposta A5 e fotografar na sala de aula.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {tips.map((tip) => {
          const Icon = tip.icon;
          return (
            <div
              key={tip.title}
              className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2"
            >
              <div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center">
                <Icon className="w-5 h-5" />
              </div>
              <h2 className="text-sm font-bold text-slate-900">{tip.title}</h2>
              <p className="text-xs text-slate-600 leading-relaxed">{tip.text}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}
