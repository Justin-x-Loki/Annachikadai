import type { Language } from '../functions/_shared/contracts/types.ts';
import { PRODUCTS } from './products.ts';
import type { SeedAlias } from './types.ts';
import { normalisePhrase } from './util.ts';

type Group = Partial<Record<Language, string[]>>;

// Hand-written aliases: sku -> phrases per language (romanised Tamil / Hindi). Global (shop_id null).
const GROUPS: [string, Group][] = [
  // --- staples ---
  [
    'sugar-loose',
    {
      ta: ['sakkarai', 'sakkara', 'sarkarai', 'sarkkarai', 'sakare', 'randu kilo sakare', 'rendu kilo sakkarai', 'oru kilo sakkarai', 'sakkarai kilo'],
      hi: ['cheeni', 'chini', 'shakkar', 'do kilo cheeni', 'ek kilo cheeni', 'paanch kilo chini'],
      en: ['sugar', 'white sugar', 'loose sugar', 'sugar kilo'],
    },
  ],
  [
    'rice-ponni-loose',
    {
      ta: ['arisi', 'ponni arisi', 'pacharisi', 'pachai arisi', 'pongal arisi', 'oru kilo arisi', 'anju kilo arisi'],
      hi: ['chawal', 'chaval', 'kachcha chawal', 'ek kilo chawal', 'do kilo chawal'],
      en: ['rice', 'raw rice', 'ponni rice', 'loose rice'],
    },
  ],
  [
    'jaggery-loose',
    {
      ta: ['vellam', 'vellam kilo', 'achu vellam', 'mandai vellam', 'oru kilo vellam', 'vellakatti'],
      hi: ['gud', 'gur', 'gudh', 'ek kilo gud', 'desi gud'],
      en: ['jaggery', 'loose jaggery', 'jaggery kilo'],
    },
  ],
  [
    'cashew-loose',
    {
      ta: ['mundhiri', 'munthiri', 'mundhiri paruppu', 'munthiri paruppu'],
      hi: ['kaju', 'kaaju', 'kaju kilo'],
      en: ['cashew', 'cashews', 'cashew nut', 'cashew nuts', 'loose cashew'],
    },
  ],
  ['rice-idli-loose', { ta: ['idli arisi'], hi: ['idli chawal'], en: ['idli rice'] }],
  ['rice-basmati-loose', { ta: ['basmati arisi'], hi: ['basmati chawal'], en: ['basmati rice', 'basmati', 'loose basmati'] }],
  [
    'atta-loose',
    {
      ta: ['atta', 'godhumai maavu', 'godhumai mavu', 'gothumai maavu'],
      hi: ['gehun ka atta', 'gehu atta', 'do kilo atta', 'ek kilo atta'],
      en: ['wheat flour', 'wheat atta', 'loose atta'],
    },
  ],
  ['aashirvaad-atta-5kg', { ta: ['aashirvaad maavu'], hi: ['aashirvaad', 'ashirvad atta'], en: ['aashirvaad atta', 'ashirvad', 'atta packet', 'five kilo atta'] }],
  ['aashirvaad-atta-1kg', { en: ['aashirvaad atta 1 kg', 'aashirvaad one kilo'] }],
  ['aashirvaad-atta-10kg', { en: ['aashirvaad atta 10 kg', 'aashirvaad ten kilo'], hi: ['bada aashirvaad atta'] }],
  ['rava-loose', { ta: ['ravai', 'rava', 'ravai kilo'], hi: ['sooji', 'suji', 'sooji kilo'], en: ['semolina', 'loose rava'] }],
  ['maida-loose', { ta: ['maida maavu', 'maida'], hi: ['maida', 'maida kilo'], en: ['refined flour', 'all purpose flour'] }],
  ['tata-salt-1kg', { ta: ['uppu', 'tata uppu', 'oru kilo uppu'], hi: ['namak', 'tata namak', 'ek kilo namak'], en: ['salt', 'tata salt', 'iodised salt'] }],
  ['tata-salt-lite-1kg', { en: ['low sodium salt', 'salt lite'] }],
  ['aashirvaad-rava-500g', { ta: ['aashirvaad ravai'], en: ['packet rava'] }],
  ['tata-sampann-poha-500g', { ta: ['aval'], hi: ['poha', 'pohe'], en: ['flattened rice', 'poha packet'] }],
  ['bambino-vermicelli-400g', { ta: ['semiya', 'sevai'], hi: ['seviyan', 'vermicelli'], en: ['vermicelli', 'bambino'] }],
  ['mtr-rava-idli-mix-500g', { en: ['idli mix', 'mtr idli mix', 'rava idli mix'] }],

  // --- oil ---
  [
    'fortune-sunflower-1l',
    {
      ta: ['ennai', 'fortune wala ennai', 'fortune ennai', 'sooriyakanthi ennai', 'oru litre ennai', 'sunflower ennai'],
      hi: ['tel', 'fortune wala tel', 'fortune tel', 'sunflower tel', 'refined tel', 'ek litre tel'],
      en: ['oil', 'fortune', 'fortune oil', 'sunflower oil', 'refined oil', 'cooking oil'],
    },
  ],
  ['fortune-sunflower-5l', { ta: ['fortune periya ennai', 'anju litre ennai'], hi: ['fortune bada tel', 'paanch litre tel'], en: ['fortune 5 litre', 'fortune 5 l oil', 'five litre oil'] }],
  ['gold-winner-1l', { ta: ['gold winner ennai'], hi: ['gold winner tel'], en: ['gold winner', 'gold winner oil'] }],
  ['gold-winner-5l', { en: ['gold winner 5 litre', 'gold winner 5 l'], ta: ['gold winner periya ennai'] }],
  ['sundrop-heart-1l', { en: ['sundrop', 'sundrop oil', 'sundrop heart'], hi: ['sundrop tel'], ta: ['sundrop ennai'] }],
  ['saffola-gold-1l', { en: ['saffola', 'saffola oil', 'saffola gold'], hi: ['saffola tel'], ta: ['saffola ennai'] }],
  ['fortune-kachi-ghani-1l', { en: ['mustard oil', 'kachi ghani'], hi: ['sarson ka tel', 'sarson tel'], ta: ['kadugu ennai'] }],
  ['fortune-rice-bran-1l', { en: ['rice bran oil', 'fortune rice bran oil'], hi: ['rice bran tel'], ta: ['rice bran ennai'] }],
  ['dhara-groundnut-1l', { en: ['groundnut oil', 'peanut oil', 'dhara oil'], ta: ['kadalai ennai', 'verkadalai ennai'], hi: ['moongphali tel'] }],
  ['idhayam-gingelly-500ml', { ta: ['nalla ennai', 'idhayam nalla ennai', 'ellu ennai'], hi: ['til ka tel', 'til tel'], en: ['gingelly oil', 'sesame oil', 'idhayam oil', 'idhayam'] }],
  ['idhayam-gingelly-1l', { ta: ['periya nalla ennai'], en: ['gingelly oil 1 litre', 'idhayam 1 litre'] }],
  ['parachute-coconut-500ml', { ta: ['thengai ennai', 'thengai ennai kaal litre'], hi: ['nariyal tel', 'khopra tel'], en: ['coconut oil', 'parachute', 'parachute oil'] }],
  ['parachute-coconut-200ml', { en: ['parachute small', 'small coconut oil'], ta: ['chinna thengai ennai'] }],
  ['klf-coconad-1l', { en: ['coconad', 'klf coconut oil'], ta: ['coconad ennai'] }],
  ['dalda-vanaspati-1l', { en: ['dalda', 'vanaspati'], hi: ['dalda tel'], ta: ['dalda ennai'] }],

  // --- pulses ---
  ['toor-dal-loose', { ta: ['paruppu', 'thuvaram paruppu', 'tuvar paruppu', 'thoor paruppu'], hi: ['dal', 'toor dal', 'arhar dal', 'tur dal'], en: ['toor dal', 'pigeon pea', 'dal kilo'] }],
  ['urad-dal-loose', { ta: ['ulundhu', 'ulundu paruppu', 'ulutham paruppu', 'ulundhu paruppu'], hi: ['urad dal', 'urad'], en: ['urad dal', 'black gram'] }],
  ['moong-dal-loose', { ta: ['paasi paruppu', 'pasi paruppu'], hi: ['moong dal', 'mung dal'], en: ['moong dal', 'green gram dal'] }],
  ['chana-dal-loose', { ta: ['kadalai paruppu'], hi: ['chana dal', 'channa dal'], en: ['chana dal', 'bengal gram dal'] }],
  ['masoor-dal-loose', { ta: ['mysore paruppu', 'masoor paruppu'], hi: ['masoor dal', 'lal dal'], en: ['masoor dal', 'red lentil'] }],
  ['kabuli-chana-loose', { ta: ['kondai kadalai', 'vella kadalai'], hi: ['chole', 'kabuli chana', 'safed chana'], en: ['chickpeas', 'kabuli chana'] }],
  ['green-gram-loose', { ta: ['pachai payaru', 'payaru'], hi: ['hara moong', 'sabut moong'], en: ['whole green gram', 'green moong'] }],
  ['rajma-loose', { ta: ['rajma'], hi: ['rajma', 'rajma kilo'], en: ['kidney beans'] }],
  ['tata-sampann-toor-dal-500g', { en: ['tata sampann toor dal', 'packet toor dal'], ta: ['paruppu packet'] }],
  ['tata-sampann-toor-dal-1kg', { en: ['tata sampann toor dal 1 kg'], hi: ['bada toor dal packet'] }],
  ['tata-sampann-urad-dal-500g', { en: ['packet urad dal', 'tata sampann urad'] }],
  ['tata-sampann-moong-dal-500g', { en: ['packet moong dal', 'tata sampann moong'] }],
  ['tata-sampann-chana-dal-500g', { en: ['packet chana dal', 'tata sampann chana'] }],

  // --- spices ---
  ['mustard-loose', { ta: ['kadugu'], hi: ['sarson', 'rai'], en: ['mustard', 'mustard seeds'] }],
  ['jeera-loose', { ta: ['jeeragam', 'seeragam'], hi: ['jeera', 'zeera'], en: ['cumin', 'cumin seeds'] }],
  ['red-chilli-loose', { ta: ['vara milagai', 'kaaya milagai'], hi: ['lal mirch', 'sukhi mirch'], en: ['dry chilli', 'red chilli', 'dry red chilli'] }],
  ['tamarind-loose', { ta: ['puli', 'puli kilo'], hi: ['imli'], en: ['tamarind'] }],
  ['coriander-seeds-loose', { ta: ['malli', 'kothamalli virai'], hi: ['dhaniya', 'sabut dhaniya'], en: ['coriander seeds'] }],
  ['pepper-loose', { ta: ['milagu'], hi: ['kali mirch'], en: ['black pepper', 'pepper'] }],
  ['aachi-sambar-100g', { ta: ['sambar podi', 'sambar thool', 'aachi sambar podi'], hi: ['sambar masala'], en: ['sambar powder', 'aachi sambar', 'aachi', 'sambar masala'] }],
  ['aachi-sambar-200g', { en: ['aachi sambar 200 g', 'big sambar powder'], ta: ['periya sambar podi'] }],
  ['aachi-chicken-masala-100g', { en: ['chicken masala', 'aachi chicken masala', 'aachi chicken'], hi: ['chicken masala'], ta: ['chicken masala podi'] }],
  ['aachi-chilli-powder-200g', { ta: ['milagai thool', 'milagai podi'], hi: ['mirchi powder', 'mirch powder', 'lal mirch powder'], en: ['chilli powder', 'red chilli powder'] }],
  ['aachi-turmeric-100g', { ta: ['manjal thool', 'manjal podi'], hi: ['haldi', 'haldi powder'], en: ['turmeric powder', 'turmeric'] }],
  ['aachi-rasam-100g', { ta: ['rasam podi', 'rasam thool'], hi: ['rasam powder'], en: ['rasam powder', 'aachi rasam'] }],
  ['aachi-biryani-masala-50g', { en: ['biryani masala', 'aachi biryani'], hi: ['biryani masala'], ta: ['biryani masala podi'] }],
  ['aachi-garam-masala-50g', { en: ['aachi garam masala'], hi: ['garam masala'], ta: ['garam masala podi'] }],
  ['mtr-sambar-100g', { en: ['mtr', 'mtr sambar', 'mtr sambar powder'], ta: ['mtr sambar podi'] }],
  ['mtr-rasam-100g', { en: ['mtr rasam', 'mtr rasam powder'], ta: ['mtr rasam podi'] }],
  ['mtr-gulab-jamun-mix-200g', { en: ['gulab jamun mix', 'mtr gulab jamun'], hi: ['gulab jamun mix'] }],
  ['sakthi-sambar-200g', { en: ['sakthi', 'sakthi masala', 'sakthi sambar powder'], ta: ['sakthi sambar podi'] }],
  ['sakthi-chilli-200g', { en: ['sakthi chilli powder'], ta: ['sakthi milagai thool'] }],
  ['sakthi-turmeric-100g', { en: ['sakthi turmeric'], ta: ['sakthi manjal thool'] }],
  ['sakthi-chicken-masala-100g', { en: ['sakthi chicken masala'], ta: ['sakthi chicken masala podi'] }],
  ['everest-garam-masala-100g', { en: ['everest', 'everest garam masala'], hi: ['everest masala'] }],
  ['mdh-chana-masala-100g', { en: ['mdh', 'chana masala', 'mdh chana masala'], hi: ['chole masala'] }],

  // --- snacks ---
  ['parle-g-56g', { en: ['parle g small', 'five rupee parle'], ta: ['chinna parle'], hi: ['chhota parle g'] }],
  ['parle-g-130g', { en: ['parle', 'parle g', 'parleji', 'parle ji', 'parlegi', 'parle biscuit', 'parle biscuits', 'biscuit', 'biscuits'], hi: ['laal parle', 'parle biscuit packet', 'biskut'], ta: ['parle biscot', 'biscot'] }],
  ['parle-g-250g', { en: ['parle g 250 g', 'medium parle'] }],
  ['parle-g-800g', { en: ['parle g 800 g', 'big parle'], hi: ['bada parle'], ta: ['periya parle'] }],
  ['parle-monaco-63g', { en: ['monaco', 'parle monaco'], hi: ['monaco biscuit'] }],
  ['parle-hide-seek-100g', { en: ['hide and seek', 'hide seek'] }],
  ['britannia-good-day-75g', { en: ['good day', 'britannia', 'britannia biscuit', 'cashew biscuit'], hi: ['good day biscuit'] }],
  ['britannia-marie-gold-250g', { en: ['marie', 'marie gold', 'marie biscuit'], hi: ['marie biscuit'] }],
  ['britannia-bourbon-150g', { en: ['bourbon', 'bourbon biscuit'], hi: ['bourbon biscuit'] }],
  ['britannia-milk-bikis-100g', { en: ['milk bikis', 'milk biscuit'], hi: ['milk biscuit'] }],
  ['sunfeast-dark-fantasy-75g', { en: ['dark fantasy', 'choco fills'], hi: ['dark fantasy biscuit'] }],
  ['maggi-masala-70g', { en: ['maggi', 'maggie', 'maggi noodles', 'maggi masala', 'noodles', 'maggi packet'], hi: ['maggi packet', 'maggi noodles packet'], ta: ['maggi noodles'] }],
  ['maggi-masala-280g', { en: ['maggi 4 pack', 'maggi four pack'], hi: ['maggi chaar pack'] }],
  ['maggi-masala-840g', { en: ['maggi 12 pack', 'maggi family pack'], hi: ['maggi bara pack'] }],
  ['yippee-noodles-70g', { en: ['yippee', 'yippee noodles'], hi: ['yippee noodles'] }],
  ['lays-classic-52g', { en: ['lays', 'lays chips', 'chips', 'potato chips', 'salted chips'], hi: ['lays chips', 'chips packet'], ta: ['lays chips packet'] }],
  ['lays-magic-masala-52g', { en: ['lays masala', 'lays magic masala', 'masala chips'], hi: ['lays masala chips'] }],
  ['kurkure-masala-munch-90g', { en: ['kurkure', 'kurkure masala'], hi: ['kurkure packet'] }],
  ['bingo-mad-angles-66g', { en: ['bingo', 'mad angles'], hi: ['bingo chips'] }],
  ['haldirams-aloo-bhujia-200g', { en: ['aloo bhujia', 'haldirams bhujia', 'bhujia'], hi: ['aloo bhujia', 'bhujia'] }],
  ['haldirams-mixture-200g', { en: ['mixture', 'haldirams mixture', 'navratan mixture'], ta: ['mixture packet'], hi: ['namkeen', 'mixture namkeen'] }],
  ['cadbury-dairy-milk-50g', { en: ['dairy milk', 'cadbury', 'chocolate', 'cadbury dairy milk'], hi: ['chocolate', 'dairy milk chocolate'], ta: ['chocolate'] }],
  ['cadbury-5-star-22g', { en: ['five star', '5 star', 'five star chocolate'], hi: ['five star chocolate'] }],
  ['kitkat-4-finger-37g', { en: ['kitkat', 'kit kat'], hi: ['kitkat chocolate'] }],

  // --- dairy ---
  ['aavin-milk-500ml', { ta: ['paal', 'pal', 'aavin paal', 'paal packet', 'oru paal packet', 'rendu paal packet'], hi: ['doodh', 'doodh packet', 'aavin doodh', 'ek doodh packet', 'do doodh packet'], en: ['milk', 'aavin milk', 'milk packet', 'aavin'] }],
  ['aavin-milk-1l', { ta: ['oru litre paal'], hi: ['ek litre doodh'], en: ['aavin milk 1 litre', 'one litre milk'] }],
  ['amul-taaza-500ml', { en: ['amul', 'amul milk', 'amul taaza', 'amul dud'], hi: ['amul doodh', 'amul dud', 'amul taaza doodh'], ta: ['amul paal'] }],
  ['amul-gold-500ml', { en: ['amul gold', 'amul gold milk'], hi: ['amul gold doodh'], ta: ['amul gold paal'] }],
  ['amul-gold-1l', { en: ['amul gold 1 litre'], hi: ['amul gold ek litre'], ta: ['amul gold oru litre'] }],
  ['aavin-curd-500g', { ta: ['thayir', 'tayir', 'thayir packet', 'aavin thayir'], hi: ['dahi', 'dahi packet', 'aavin dahi'], en: ['curd', 'aavin curd', 'curd packet', 'yogurt'] }],
  ['amul-masti-dahi-400g', { en: ['masti dahi', 'amul curd', 'amul dahi'], hi: ['amul dahi', 'masti dahi'], ta: ['amul thayir'] }],
  ['amul-butter-100g', { en: ['butter', 'amul butter', 'butter packet'], hi: ['makkhan', 'amul makkhan', 'butter'], ta: ['vennai', 'amul vennai'] }],
  ['amul-butter-500g', { en: ['amul butter 500 g', 'big butter'], hi: ['bada amul butter'], ta: ['periya vennai'] }],
  ['aavin-butter-100g', { en: ['aavin butter'], ta: ['aavin vennai'], hi: ['aavin makkhan'] }],
  ['amul-cheese-slices-200g', { en: ['cheese', 'cheese slices', 'amul cheese'], hi: ['cheese slice', 'amul cheese'], ta: ['cheese slice'] }],
  ['aavin-ghee-200ml', { ta: ['nei', 'aavin nei', 'chinna nei'], hi: ['ghee', 'aavin ghee', 'chhota ghee'], en: ['ghee', 'aavin ghee 200 ml'] }],
  ['aavin-ghee-500ml', { ta: ['aavin nei 500', 'arai litre nei'], hi: ['aavin ghee 500'], en: ['aavin ghee 500 ml'] }],
  ['amul-ghee-1l', { en: ['amul ghee', 'amul ghee 1 litre'], hi: ['amul ghee', 'desi ghee'], ta: ['amul nei'] }],
  ['modern-bread-400g', { en: ['bread', 'bread packet', 'sandwich bread', 'modern bread'], ta: ['bredu', 'bread pocket'], hi: ['double roti', 'pav', 'bread wala'] }],
  ['amul-paneer-200g', { en: ['paneer', 'amul paneer'], hi: ['paneer', 'amul paneer'], ta: ['paneer packet'] }],

  // --- detergents ---
  // 'surf' / 'surf excel' also map to the 1 kg pack below: two rows for one phrase = deliberately
  // ambiguous, so plain "Surf" yields the "?" line with 500 g / 1 kg choice chips (PRD OB-9 demo).
  ['surf-excel-500g', { hi: ['chhota surf', 'chota surf', 'achhota surf', 'chhota surf excel'], ta: ['cota surf', 'chinna surf', 'chinna surf excel'], en: ['surf', 'surf excel', 'small surf', 'small surf excel', 'surf excel 500', 'surf excel half kilo'] }],
  ['surf-excel-1kg', { en: ['surf', 'surf excel', 'surf powder', 'washing powder', 'detergent', 'surf excel 1 kg'], hi: ['surf excel powder', 'kapde dhone ka powder'], ta: ['surf powder packet', 'thuni powder'] }],
  ['surf-excel-2kg', { hi: ['bada surf', 'bada surf excel'], ta: ['periya surf', 'periya surf excel'], en: ['big surf', 'big surf excel', 'surf excel 2 kg'] }],
  ['rin-powder-1kg', { en: ['rin', 'rin powder'], hi: ['rin powder'], ta: ['rin podi'] }],
  ['rin-powder-500g', { en: ['rin powder 500 g', 'small rin'], hi: ['chhota rin'] }],
  ['rin-bar-250g', { en: ['rin bar', 'rin soap'], hi: ['rin sabun', 'rin bar sabun'], ta: ['rin soap'] }],
  ['tide-plus-1kg', { en: ['tide', 'tide powder', 'tide plus'], hi: ['tide powder'], ta: ['tide podi'] }],
  ['tide-plus-500g', { en: ['small tide', 'tide 500 g'], hi: ['chhota tide'] }],
  ['ariel-matic-1kg', { en: ['ariel', 'ariel powder'], hi: ['ariel powder'], ta: ['ariel podi'] }],
  ['wheel-active-1kg', { en: ['wheel', 'wheel powder'], hi: ['wheel powder'], ta: ['wheel podi'] }],
  ['ghadi-detergent-1kg', { en: ['ghadi', 'ghadi powder'], hi: ['ghadi powder'] }],
  ['vim-bar-250g', { en: ['vim', 'vim bar', 'dishwash bar'], hi: ['vim bar', 'bartan sabun'], ta: ['vim bar', 'paathiram soap'] }],
  ['vim-bar-500g', { en: ['big vim bar', 'vim 500 g'] }],
  ['vim-liquid-500ml', { en: ['vim liquid', 'dishwash liquid'], hi: ['vim liquid'], ta: ['vim liquid'] }],
  ['harpic-500ml', { en: ['harpic', 'toilet cleaner'], hi: ['harpic'], ta: ['harpic'] }],
  ['lizol-500ml', { en: ['lizol', 'floor cleaner'], hi: ['lizol', 'phenyl'], ta: ['lizol'] }],
  ['comfort-fabric-220ml', { en: ['comfort', 'fabric conditioner'], hi: ['comfort'] }],

  // --- personal care ---
  ['colgate-strong-teeth-100g', { en: ['colgate', 'colgate paste', 'toothpaste', 'tooth paste'], hi: ['colgate paste', 'dant manjan', 'toothpaste'], ta: ['colgate paste', 'pal paste'] }],
  ['colgate-strong-teeth-200g', { en: ['big colgate', 'colgate 200 g'], hi: ['bada colgate'], ta: ['periya colgate'] }],
  ['colgate-maxfresh-150g', { en: ['colgate maxfresh', 'maxfresh', 'gel toothpaste'], hi: ['colgate maxfresh'] }],
  ['pepsodent-100g', { en: ['pepsodent'], hi: ['pepsodent paste'] }],
  ['dabur-red-100g', { en: ['dabur red', 'dabur paste', 'red toothpaste'], hi: ['dabur red paste', 'lal dant manjan'] }],
  ['lifebuoy-100g', { en: ['lifebuoy', 'lifebuoy soap', 'soap'], hi: ['lifebuoy sabun', 'sabun', 'saabun'], ta: ['lifebuoy soap', 'saabu', 'sabbu'] }],
  ['lux-soap-100g', { en: ['lux', 'lux soap'], hi: ['lux sabun'], ta: ['lux saabu'] }],
  ['medimix-classic-125g', { en: ['medimix', 'medimix soap', 'medimix classic'], hi: ['medimix sabun'], ta: ['medimix saabu'] }],
  ['medimix-classic-75g', { en: ['small medimix', 'medimix 75 g'], ta: ['chinna medimix'], hi: ['chhota medimix'] }],
  ['santoor-100g', { en: ['santoor', 'santoor soap'], hi: ['santoor sabun'], ta: ['santoor saabu'] }],
  ['cinthol-100g', { en: ['cinthol', 'cinthol soap'], hi: ['cinthol sabun'] }],
  ['dettol-soap-125g', { en: ['dettol', 'dettol soap'], hi: ['dettol sabun'], ta: ['dettol saabu'] }],
  ['pears-soap-100g', { en: ['pears', 'pears soap'], hi: ['pears sabun'] }],
  ['clinic-plus-175ml', { en: ['clinic plus', 'shampoo', 'clinic plus shampoo'], hi: ['clinic plus shampoo', 'shampoo bottle'], ta: ['clinic plus shampoo', 'thalai shampoo'] }],
  ['clinic-plus-340ml', { en: ['big clinic plus', 'clinic plus 340 ml'], hi: ['bada clinic plus'], ta: ['periya clinic plus'] }],
  ['sunsilk-180ml', { en: ['sunsilk', 'sunsilk shampoo'], hi: ['sunsilk shampoo'] }],
  ['head-shoulders-180ml', { en: ['head and shoulders', 'head shoulders', 'anti dandruff shampoo'], hi: ['head and shoulders shampoo'] }],

  // --- beverages ---
  ['tata-tea-gold-250g', { en: ['tea', 'tea powder', 'tata tea', 'tata tea gold', 'chai patti'], hi: ['chai patti', 'chai', 'tea powder'], ta: ['tea thool', 'tea podi', 'chai'] }],
  ['red-label-tea-250g', { en: ['red label', 'brooke bond', 'red label tea'], hi: ['red label chai'], ta: ['red label tea thool'] }],
  ['bru-instant-100g', { en: ['bru', 'bru coffee', 'instant coffee'], hi: ['bru coffee'], ta: ['bru kaapi'] }],
  ['nescafe-classic-50g', { en: ['nescafe', 'nescafe coffee'], hi: ['nescafe coffee'], ta: ['nescafe kaapi'] }],
  ['narasus-coffee-200g', { en: ['filter coffee', 'narasus coffee', 'narasus'], ta: ['kaapi', 'kaapi podi', 'filter kaapi'], hi: ['coffee powder', 'filter coffee'] }],
  ['boost-500g', { en: ['boost', 'boost health drink'], hi: ['boost powder'], ta: ['boost podi'] }],
  ['horlicks-500g', { en: ['horlicks', 'horlicks powder'], hi: ['horlicks powder'], ta: ['horlicks podi'] }],
  ['bisleri-1l', { en: ['water bottle', 'bisleri', 'drinking water', 'mineral water'], hi: ['pani bottle', 'paani bottle', 'bisleri bottle'], ta: ['thanni bottle', 'thanneer bottle'] }],
  ['coca-cola-750ml', { en: ['coke', 'coca cola', 'cola'], hi: ['coke bottle', 'cold drink'], ta: ['coke bottle', 'cool drinks'] }],
  ['maaza-600ml', { en: ['maaza', 'mango drink'], hi: ['maaza bottle'], ta: ['maaza bottle'] }],

  // --- native script (Tamil / Devanagari), for transcripts Sarvam returns in script ---
  // The matcher romanises these exactly like a transcript (romaniseNativeScript), so spell them the
  // way Sarvam writes the word. Checked against shop 1's catalogue: each is an exact, locked hit,
  // except the bare Surf words, which tie 500 g and 1 kg on purpose (like the romanised 'surf').
  ['parle-g-130g', { ta: ['பார்லே ஜி', 'பார்லேஜி'], hi: ['पारले जी', 'पारले-जी'] }],
  ['surf-excel-500g', { ta: ['சர்ஃப்', 'சர்ப்', 'சர்ஃப் எக்செல்', 'சின்ன சர்ஃப்'], hi: ['सर्फ', 'सर्फ एक्सेल', 'छोटा सर्फ'] }],
  ['surf-excel-1kg', { ta: ['சர்ஃப்', 'சர்ப்', 'சர்ஃப் எக்செல்'], hi: ['सर्फ', 'सर्फ एक्सेल'] }],
  ['fortune-sunflower-1l', { ta: ['ஃபார்ச்சூன்', 'ஃபார்ச்சூன் ஆயில்', 'ஃபார்ச்சூன் எண்ணெய்'], hi: ['फॉर्च्यून', 'फॉर्च्यून तेल'] }],
  ['maggi-masala-70g', { ta: ['மேகி', 'மேக்கி'], hi: ['मैगी'] }],
  ['sugar-loose', { ta: ['சக்கரை', 'சர்க்கரை', 'சீனி'], hi: ['चीनी', 'शक्कर'] }],
];

function build(): SeedAlias[] {
  const seen = new Set<string>();
  const out: SeedAlias[] = [];
  const add = (phrase: string, language: Language, sku: string) => {
    const p = normalisePhrase(phrase);
    if (!p) return;
    const key = `${p}|${sku}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ phrase: p, language, sku });
  };
  for (const [sku, group] of GROUPS) {
    for (const lang of ['ta', 'hi', 'en'] as const) {
      for (const phrase of group[lang] ?? []) add(phrase, lang, sku);
    }
  }
  // Every product's canonical name is also an English alias.
  for (const p of PRODUCTS) add(p.name, 'en', p.sku);
  return out;
}

export const ALIASES: SeedAlias[] = build();
