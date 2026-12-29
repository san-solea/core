// The filler words of Faker, the test data library some bots fill forms with: `faker.lorem.word()`
// in @faker-js/faker 10.6.0, without the ones that are also people's names (carmen, sol, vero…).
/*! Word list from Faker, under this license:
 *
 * Faker - Copyright (c) 2022-2025
 *
 * This software consists of voluntary contributions made by many individuals.
 * For exact contribution history, see the revision history
 * available at https://github.com/faker-js/faker
 *
 * Permission is hereby granted, free of charge, to any person obtaining
 * a copy of this software and associated documentation files (the
 * "Software"), to deal in the Software without restriction, including
 * without limitation the rights to use, copy, modify, merge, publish,
 * distribute, sublicense, and/or sell copies of the Software, and to
 * permit persons to whom the Software is furnished to do so, subject to
 * the following conditions:
 *
 * The above copyright notice and this permission notice shall be
 * included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 * MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
 * LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
 * OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
 * WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
const WORDS = new Set((
  'a ab abbas abduco abeo abscido absconditus absens absorbeo absque abstergo absum abundans abutor accedo ' +
  'accendo acceptus accommodo accusamus accusantium accusator acer acerbitas acervus acidus acies acquiro acsi ' +
  'ad adaugeo addo adduco ademptio adeo adeptio adfectus adfero adficio adflicto adhaero adhuc adicio adimpleo ' +
  'adinventitias adipisci adipiscor adiuvo administratio admiratio admitto admoneo admoveo adnuo adopto adsidue ' +
  'adstringo adsuesco adsum adulatio adulescens aduro advenio adversus advoco aedificium aeger aegre aegrotatio ' +
  'aegrus aeneus aequitas aequus aer aestas aestivus aestus aetas aeternus ager aggero aggredior agnitio ' +
  'agnosco ago ait aiunt alias alienus alii alioqui aliqua aliquam aliquid alius allatus alo alter altus alveus ' +
  'amaritudo ambitus ambulo amet amicitia amiculum amissio amitto amo amor amoveo amplexus amplitudo amplus ' +
  'ancilla angelus angulus angustus animadverto animi animus annus anser ante antea antepono antiquus aperiam ' +
  'aperio aperte apostolus apparatus appello appono appositus approbo apto aptus apud aqua aranea arbitro arbor ' +
  'arbustum arca arceo arcesso architecto arcus argentum argumentum arguo arma armarium aro ars articulus ' +
  'artificiose arto arx ascisco ascit asper asperiores aspernatur aspicio asporto assentator assumenda astrum ' +
  'at atavus ater atque atqui atrocitas atrox attero attollo attonbitus auctor auctus audacia audax audentia ' +
  'audeo audio auditor aufero aureus aurum aut autem autus auxilium avaritia avarus aveho averto baiulus balbus ' +
  'barba bardus basium beatae beatus bellicus bellum bene beneficium benevolentia benigne bestia bibo bis ' +
  'blandior blanditiis bonus bos brevis cado caecus caelestis caelum calamitas calcar calco calculus callide ' +
  'campana candidus canis canonicus canto capillus capio capitulus capto caput carbo carcer careo caries ' +
  'cariosus caritas carpo carus casso caste casus catena caterva cattus cauda causa caute caveo cavus cedo ' +
  'celebrer celer celo cena cenaculum ceno censura centum cerno cernuus certe certus cervus cetera charisma ' +
  'chirographum cibo cibus cicuta cilicium cimentarius ciminatio cinis circumvenio cito civis civitas clam ' +
  'clamo clarus claudeo claustrum clementia clibanus coadunatio coaegresco coepi coerceo cogito cognatus ' +
  'cognomen cogo cohaero cohibeo cohors colligo collum colo color coma combibo comburo comedo comes cometes ' +
  'comis comitatus commemoro comminor commodi commodo communis comparo compello complectus compono comprehendo ' +
  'comptus conatus concedo concido conculco condico conduco confero confido conforto confugo congregatio ' +
  'conicio coniecto conitor coniuratio conqueror conscendo consectetur consequatur consequuntur conservo ' +
  'considero conspergo constans consuasor contabesco contego contigo contra conturbo conventus convoco copia ' +
  'copiose cornu corona corporis corpus correptius corrigo corroboro corrumpo corrupti coruscus cotidie crapula ' +
  'cras crastinus creator creber crebro credo creo creptio crepusculum cresco creta cribro crinis cruciamentum ' +
  'crudelis cruentus crur crustulum crux cubicularis cubitum cubo cui cuius culpa culpo cultellus cultura cum ' +
  'cumque cunabula cunae cunctatio cupiditas cupiditate cupio cuppedia cupressus cur cura curatio curia ' +
  'curiositas curis curo curriculum currus cursim curso cursus curto curtus curvo custodia damnatio damno ' +
  'dapifer debeo debilito debitis decens decerno decet decimus decipio decor decretum decumbo dedecor dedico ' +
  'deduco defaeco defendo defero defessus defetiscor deficio defleo defluo defungo degenero degero degusto ' +
  'deinde delectatio delectus delego deleniti deleo delibero delicate delinquo deludo demens demergo demitto ' +
  'demo demonstro demoror demulceo demum denego denique dens denuncio denuo deorsum depereo depono depopulo ' +
  'deporto depraedor deprecator deprimo depromo depulso deputo derelinquo derideo deripio deserunt desidero ' +
  'desino desipio desolo desparatus despecto dicta dignissimos distinctio dolor dolore dolorem doloremque ' +
  'doloribus dolorum ducimus ea eaque earum eius eligendi enim eos error esse est et eum eveniet ex excepturi ' +
  'exercitationem expedita explicabo facere facilis fuga fugiat fugit harum hic id illo illum impedit in ' +
  'incidunt infit inflammatio inventore ipsa ipsam ipsum iste itaque iure iusto labore laboriosam laborum ' +
  'laudantium libero magnam magni maiores minima minus modi molestiae molestias mollitia natus necessitatibus ' +
  'nemo neque nesciunt nihil nisi nobis non nostrum nulla numquam occaecati ocer odio odit officia officiis ' +
  'omnis optio paens pariatur patior patria patrocinor patruus pauci paulatim pauper pax peccatus pecco pecto ' +
  'pectus pecus peior pel perferendis perspiciatis placeat porro possimus praesentium provident quae quaerat ' +
  'quam quas quasi qui quia quibusdam quidem quis quisquam quo quod quos ratione recusandae reiciendis rem ' +
  'repellat repellendus reprehenderit repudiandae rerum saepe sapiente sed sequi similique sint sit socius ' +
  'sodalitas soleo solio solitudo solium sollers sollicito solum solus soluta solutio solvo somniculosus somnus ' +
  'sonitus sono sophismata sopor sordeo sortitus spargo speciosus spectaculum speculum sperno spero spes ' +
  'spiculum spiritus spoliatio sponte stabilis statim statua stillicidium stipes stips sto strenuus strues ' +
  'studio stultus suadeo suasoria sub subito subiungo sublime subnecto subseco substantia subvenio succedo ' +
  'succurro sufficio suffoco suffragium suggero sui sulum sum summa summisse summopere sumo sumptus sunt ' +
  'supellex super suppellex supplanto suppono supra surculus surgo sursum suscipio suscipit suspendo sustineo ' +
  'suus synagoga tabella tabernus tabesco tabgo tabula taceo tactus taedium talio talis talus tamdiu tamen ' +
  'tametsi tamisium tamquam tandem tantillus tantum tardus tego temeritas temperantia templum tempora tempore ' +
  'temporibus temptatio tempus tenax tendo teneo tener tenetur tenuis tenus tepesco tepidus ter terebro teres ' +
  'terga tergeo tergiversatio tergo tergum termes terminatio tero terra terreo territo terror tersus tertius ' +
  'testimonium texo textilis textor textus thalassinus theatrum theca thema theologus thermae thesaurus thesis ' +
  'thorax thymbra thymum tibi timidus timor titulus tolero tollo tondeo tonsor torqueo torrens tot totam ' +
  'totidem toties totus tracto trado traho trans tredecim tremo trepide tres tribuo tricesimus triduana ' +
  'tripudio tristis triumphus trucido truculenter tubineus tui tum tumultus tunc turba turbo turpis tutamen ' +
  'tutis tyrannus uberrime ubi ulciscor ullam ullus ulterius ultio ultra umbra umerus umquam unde undique ' +
  'universe unus urbanus urbs uredo usitas usque ustilo ustulo usus ut uter uterque utilis utique utor utpote ' +
  'utrimque utroque utrum uxor vaco vacuus vado vae valde valens valeo valetudo validus vallum vapulus varietas ' +
  'varius vehemens vel velit velociter velum velut venia veniam venio ventito ventosus ventus venustas ver ' +
  'verbera verbum vere verecundia vereor vergo veritas veritatis versus verto verumtamen verus vesco vesica ' +
  'vesper vespillo vester vestigium vestrum vetus via vicinus vicissitudo victus videlicet video viduo vigilo ' +
  'vigor vilicus vilis vilitas villa vinco vinculum vindico vinitor vinum vir virga virgo viridis viriliter ' +
  'virtus vis viscus vitae vitiosus vitium vivo vix vobis vociferor voco volaticus volo volubilis voluntarius ' +
  'volup voluptas voluptate voluptatem voluptates voluptatibus voluptatum volutabrum volva vomer vomica vomito ' +
  'vorago vorax voro vos votum voveo vox vulariter vulgaris vulgivagus vulgo vulgus vulnero vulnus vulpes ' +
  'vulticulus xiphias'
).split(' '))

// Every text the visitor wrote is one filler word, as the bot types it (lowercase, nothing else),
// and there are two or more: name and message. One alone may be a real request («cena», «video»)
// and any other single word («chapa», «presupuesto», «llámame») never counts.
export function looksLikeFiller (texts: string[]): boolean {
  const written = texts.map(text => text.trim()).filter(Boolean)
  return written.length > 1 && written.every(text => WORDS.has(text))
}
