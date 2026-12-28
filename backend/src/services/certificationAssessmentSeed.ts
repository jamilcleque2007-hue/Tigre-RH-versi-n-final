import forms from './TigreRH_Examenes_Constancias.json' with { type: 'json' };

const { examenes, constancias } = forms;

// Keep the same question ids as the original drafts. Imported exams have no approved keys.
const importedBank = (campaign: keyof typeof examenes) => ({
  campaign,
  topics: constancias.por_campana[campaign],
  questions: examenes[campaign].preguntas.map((item, index) => ({
    id: `q${index + 1}`, prompt: item.pregunta, type: 'single', required: true,
    options: item.opciones, rows: [], key: item.clave, points: item.puntos,
    reinforcement: '', reviewGuide: '',
  })),
});

export const assessmentSeed = {
  commonTopics: constancias.comunes,
  declaration: constancias.declaracion_jurada,
  campaigns: [
    {
      campaign: 'Entel Empresas RUC 10',
      topics: constancias.por_campana['Entel Empresas RUC 10'],
      "questions": [
        {
          "id": "q1",
          "prompt": "Un ejecutivo contacta a un potencial cliente RUC 10 para ofrecer portabilidad. ¿Cuál es la mejor forma de iniciar?",
          "type": "single",
          "required": true,
          "options": [
            "A. “Hola, lo llamo para ofrecerle planes.”",
            "B. “Hola, soy Carlos, ¿quiere cambiarse a Entel?”",
            "C. “Hola, te saluda Carlos Pérez de Entel Empresas. ¿Tengo el gusto de hablar con el titular de la línea?”",
            "D. “Buenos días, tenemos una promoción del 50%.”"
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q2",
          "prompt": "El cliente pregunta directamente: “¿Cuánto cuesta el plan ilimitado?”. ¿Cuál debería ser la mejor acción del asesor?",
          "type": "single",
          "required": true,
          "options": [
            "A. Ofrecer inmediatamente el S/79.90.",
            "B. Preguntar cuántas líneas tiene, operador actual, cuánto paga y cómo utiliza su servicio.",
            "C. Ofrecer el S/129.90 porque tiene más beneficios.",
            "D. Preguntar primero dónde quiere recibir el chip."
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q3",
          "prompt": "Un cliente RUC 10 tiene una línea en otro operador y quiere cambiarse a Entel sin perder su número. ¿Qué operación corresponde?",
          "type": "single",
          "required": true,
          "options": [
            "A. Línea nueva.",
            "B. Renovación.",
            "C. Migración interna.",
            "D. Portabilidad."
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q4",
          "prompt": "Un cliente quiere portar una línea al Power S/39.90 y solicita el 50% por 12 meses. ¿Qué corresponde?",
          "type": "single",
          "required": true,
          "options": [
            "A. Paga S/19.95 por 12 meses.",
            "B. Paga S/19.90 por 12 meses.",
            "C. No accede a esta promoción porque comienza desde S/59.90.",
            "D. Debe portar una segunda línea."
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q5",
          "prompt": "Un cliente porta una línea al Power S/59.90. ¿Cuánto pagará aplicando el 50% por 12 meses?",
          "type": "single",
          "required": true,
          "options": [
            "A. S/19.90",
            "B. S/24.95",
            "C. S/29.95",
            "D. S/39.95"
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q6",
          "prompt": "Un emprendedor quiere portar una sola línea, utiliza constantemente internet para su negocio y busca internet ilimitado. Actualmente paga cerca de S/45 mensuales y no quiere superar ese presupuesto durante el primer año. ¿Cuál sería la propuesta comercial más adecuada?",
          "type": "single",
          "required": true,
          "options": [
            "A. Power S/59.90 a precio regular, porque está dentro de su presupuesto.",
            "B. Power Ilim S/79.90 con 50% de descuento por 12 meses, quedando en S/39.95",
            "C. Power Ilim S/79.90 a S/19.90 por 12 meses por tratarse de portabilidad.",
            "D. Power S/49.90 al 50%, porque cualquier plan con promoción incluye internet ilimitado."
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q7",
          "prompt": "Un cliente RUC 10 quiere portar 3 líneas. Durante la llamada indica que busca pagar lo menos posible y el asesor le propone contratar el Power S/59.90, dejando la primera línea con 50% de descuento y las otras dos a S/19.90 cada una por 12 meses. ¿Qué debería hacer correctamente el asesor?",
          "type": "single",
          "required": true,
          "options": [
            "A. Mantener la propuesta, porque al portar 3 líneas ya califica como multilínea.",
            "B. Aplicar S/19.90 a las tres líneas para mejorar la oferta.",
            "C. Indicar que la promoción multilínea no aplica en el Power S/59.90",
            "D. Aplicar únicamente el 50% a las tres líneas del Power S/59.90."
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q8",
          "prompt": "Durante el sondeo, un cliente indica que quiere pagar lo menos posible, pero también señala que utiliza internet durante toda su jornada laboral y no quiere quedarse sin navegación.",
          "type": "single",
          "required": true,
          "options": [
            "A. Ofrecer automáticamente el plan S/49.90 por ser más económico.",
            "B. Recomendar el Power Ilim S/79.90 explicando por qué responde mejor a su necesidad y presentar la promoción correspondiente.",
            "C. Ofrecer el S/39.90 porque todos los planes tienen las mismas condiciones.",
            "D. Elegir el plan sin explicarle las diferencias."
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q9",
          "prompt": "Un cliente RUC 10 atiende la llamada. El asesor realiza saludo y sondeo. El cliente tiene 3 líneas, se interesa por el Power Ilim S/79.90, escucha la promoción y solicita que le envíen la propuesta por WhatsApp para revisarla con su socio.",
          "type": "single",
          "required": true,
          "options": [
            "A. No Contacto → Cliente no contesta.",
            "B. Contacto No Efectivo → Cliente ocupado.",
            "C. Contacto Efectivo → Interesado → Se envía propuesta.",
            "D. Contacto Efectivo → No interesado."
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q10",
          "prompt": "Un cliente recibe su chip el 20 de agosto, por lo tanto se activa el 21 de agosto. Su ciclo regular comienza el 26 de agosto. Para este ejercicio considera que el prorrateo corresponde a los días comprendidos entre la activación y el día anterior al inicio del nuevo ciclo. ¿Qué días deben considerarse para el prorrateo?",
          "type": "single",
          "required": true,
          "options": [
            "A. Del 20 al 25.",
            "B. Del 21 al 25.",
            "C. Del 21 al 26.",
            "D. Desde el 26 en adelante."
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q11",
          "prompt": "El cliente acepta el Power Ilim 79.90 y confirma que desea portar sus líneas. ¿Cuál es el mejor cierre?",
          "type": "single",
          "required": true,
          "options": [
            "A. “¿Qué le parece si lo piensa?”",
            "B. “¿Desea contratar?”",
            "C. “Perfecto, avanzamos con la portabilidad. ¿Prefiere recibir sus chips por delivery o realizar el recojo?”",
            "D. “Entonces lo llamamos nuevamente la próxima semana.”"
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q12",
          "prompt": "El cliente indica: Usa mucho internet. Trabaja desde el celular. Viaja ocasionalmente. Tiene 3 líneas. Quiere reducir su gasto mensual. ¿Cuál es la mejor estrategia?",
          "type": "single",
          "required": true,
          "options": [
            "A. Ofrecer tres Power 39.90.",
            "B. Presentar Power Ilim 79.90 y explicar la promoción multilínea: primera S/39.95 + dos adicionales S/19.90 durante 12 meses.",
            "C. Ofrecer únicamente el plan más caro.",
            "D. Hablar solo del descuento sin mencionar beneficios."
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q13",
          "prompt": "El cliente dice: “Me gusta el 79.90, pero está muy caro.” ¿Qué respuesta muestra un mejor manejo de objeción?",
          "type": "single",
          "required": true,
          "options": [
            "A. “Entonces busquemos el plan más barato.”",
            "B. “No es caro porque tiene muchos beneficios.”",
            "C. “Entiendo que el precio sea importante. En portabilidad monolínea el Power Ilim 79.90 puede quedar en S/39.95 durante 12 meses; además revisemos si sus beneficios responden al uso que me comentó.”",
            "D. “Ese es el precio y no se puede hacer nada.”"
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q14",
          "prompt": "María tiene una bodega, cuenta con DNI y un RUC que comienza con 10. Desea contratar una línea para recibir pedidos de sus clientes. ¿Qué tipo de cliente es María?",
          "type": "single",
          "required": true,
          "options": [
            "A. Persona jurídica con RUC 20",
            "B. Persona natural con actividad económica y RUC 10",
            "C. Cliente corporativo sin negocio",
            "D. Cliente únicamente prepago"
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q15",
          "prompt": "Un cliente contrata una línea a mitad de su ciclo y pregunta si su primer recibo será exactamente igual al cargo fijo del plan. ¿Qué debe responder el ejecutivo?",
          "type": "single",
          "required": true,
          "options": [
            "A. Siempre pagará exactamente el cargo fijo",
            "B. El primer recibo no tendrá ningún cobro",
            "C. Puede incluir un cobro proporcional desde la activación hasta el cierre del ciclo",
            "D. El primer recibo se paga después de seis meses"
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q16",
          "prompt": "Un cliente con plan de S/59.90, equipo compatible y software actualizado está dentro de un sótano sin señal y no logra conectarse a Starlink. ¿Qué indicación es correcta?",
          "type": "single",
          "required": true,
          "options": [
            "A. Debe permanecer dentro del sótano y esperar",
            "B. Debe conectarse primero a una red Wi-Fi",
            "C. Debe ubicarse al aire libre, sin obstrucciones, y verificar que roaming y VoLTE estén activos",
            "D. Debe cambiar obligatoriamente al plan más costoso"
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q17",
          "prompt": "¿Cuál de estas alternativas contiene las aplicaciones que se han trabajado dentro del beneficio Starlink?",
          "type": "single",
          "required": true,
          "options": [
            "A. AccuWeather, Maps, AllTrails y X.",
            "B. Netflix, TikTok, Spotify y Facebook.",
            "C. YouTube, Instagram, Uber y Netflix.",
            "D. Teams, Facebook, Spotify y TikTok."
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q18",
          "prompt": "Durante la validación de un cliente que desea realizar una portabilidad RUC 10, el asesor consulta su información y encuentra: Estado del contribuyente: ACTIVO Condición del domicilio fiscal: HABIDO ¿Qué significa esta información?",
          "type": "single",
          "required": true,
          "options": [
            "A. El RUC está suspendido y no puede realizar operaciones.",
            "B. El RUC se encuentra vigente y SUNAT reconoce su domicilio fiscal declarado.",
            "C. El cliente tiene una deuda pendiente con SUNAT.",
            "D. El RUC corresponde obligatoriamente a una empresa RUC 20."
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q19",
          "prompt": "Un cliente RUC 10 quiere portar su línea a Entel. Al validar la información se identifica que su último recibo ya venció y continúa pendiente de pago.",
          "type": "single",
          "required": true,
          "options": [
            "A. Continuar porque la deuda queda con el operador anterior.",
            "B. Continuar si contratará el Power Ilim 79.90.",
            "C. Informar que existe una deuda exigible que puede generar el rechazo de la portabilidad y solicitar que regularice el pago.",
            "D. Cambiar la solicitud a línea nueva sin informar al cliente."
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        },
        {
          "id": "q20",
          "prompt": "Durante el sondeo se confirma que el cliente ya cuenta con servicios activos de Entel y no requiere contratar una nueva línea. ¿Qué corresponde?",
          "type": "single",
          "required": true,
          "options": [
            "A. No Contacto",
            "B. Contacto No Efectivo",
            "C. Contacto Efectivo → No interesado → Cliente ya es Entel",
            "D. Contacto Efectivo → Venta"
          ],
          "rows": [],
          "key": null,
          "points": 1,
          "reinforcement": "",
          "reviewGuide": ""
        }
      ]
    },
    importedBank('Entel Empresas RUC 20'),
    importedBank('Culqi'),
  ],
};
